    /* ===== Global Search (Titlebar Center + Ctrl+K) ===== */
    const GLOBAL_SEARCH_TABS = [
      { key: 'all', label: '全部' },
      { key: 'actions', label: '功能' },
      { key: 'notes', label: '笔记' },
      { key: 'docs', label: '文档' },
      { key: 'files', label: '设备文件' },
      { key: 'calendar', label: '日历' },
      { key: 'recorder', label: '录音' },
      { key: 'album', label: '相册' },
    ];

    const GLOBAL_SEARCH_ACTIONS = [
      { key: 'home', title: '首页', sub: '设备概览与互联状态', icon: 'i-home', kw: 'home shouye 首页 概览', run: () => navTo('home') },
      { key: 'connect', title: '连接中心', sub: '近场唤醒 / USB / 局域网 / 云端跨网连接', icon: 'i-link', kw: 'connect lianjie adb usb wifi 连接中心 跨网', run: () => navTo('connect') },
      { key: 'notes', title: '原子笔记', sub: '同步查看与编辑云端笔记', icon: 'i-note', kw: 'notes biji 笔记 原子笔记', run: () => openAppPage('notes') },
      { key: 'docs', title: '云端文档', sub: 'PDF / Word / Excel / PPT / TXT', icon: 'i-doc', kw: 'docs wendang 文档 pdf word excel ppt txt', run: () => openAppPage('docs') },
      { key: 'album', title: '设备相册', sub: '分类浏览缩略图与拖拽导出', icon: 'i-photo', kw: 'album xiangce 相册 照片 视频 图片', run: () => openAppPage('album') },
      { key: 'calendar', title: '日历', sub: '云端日程双向同步', icon: 'i-cal', kw: 'calendar rili 日历 日程 会议 提醒', run: () => openAppPage('calendar') },
      { key: 'recorder', title: '录音机', sub: '设备与云端录音播放及转写', icon: 'i-mic', kw: 'recorder luyin 录音 转写 纪要', run: () => openAppPage('recorder') },
      { key: 'relay', title: '任务接力', sub: '电话 / 验证码 / 通知 / 图片接力', icon: 'i-relay', kw: 'relay renwu 任务接力 验证码 通知 来电', run: () => openAppPage('relay') },
      { key: 'camera', title: '共享摄像头', sub: '将手机摄像头共享给电脑', icon: 'i-camera', kw: 'camera shexiangtou 共享摄像头 相机', run: () => openAppPage('camera') },
      { key: 'earbuds', title: '耳机专区', sub: 'vivo / 华为 / OPPO 蓝牙耳机控制', icon: 'i-earbuds', kw: 'earbuds erji tws 耳机 降噪 至臻大师', run: () => openAppPage('earbuds') },
      { key: 'stylus', title: '手写笔专区', sub: 'vivo / iQOO 手写笔蓝牙直连与按键遥控', icon: 'i-stylus', kw: 'stylus pencil shouxiebi 手写笔 翻页 ppt', run: () => openAppPage('stylus') },
      { key: 'clouddisk', title: 'vivo 云盘', sub: '云端文件管理与下载', icon: 'i-cloud', kw: 'clouddisk yunpan 云盘 网盘', run: () => openCloudServicePage('clouddisk') },
      { key: 'findphone', title: '查找设备', sub: '远程定位、响铃与锁定', icon: 'i-finddevice', kw: 'findphone chazhao 查找设备 定位 响铃', run: () => openCloudServicePage('findphone') },
      { key: 'remotepc', title: '远控 PC', sub: '手机跨网远程控制本机桌面', icon: 'i-remote', kw: 'remotepc yuankong 远控 pc 远程桌面', check: () => Boolean(state.remotePc && (state.remotePc.dependsAvailable || state.remotePc.installed)), run: () => openAppPage('remote-pc') },
      { key: 'extras', title: '其他功能', sub: '实验性与扩展工具中心', icon: 'i-grid', kw: 'extras other qita 其他 其他功能 扩展 实验', run: () => openExtras() },
      { key: 'reverse-audio', title: '反向音频流', sub: '将电脑声音实时发送到手机或平板播放', icon: 'i-speaker', kw: 'reverse audio yinpin 反向音频 音频流 电脑声音 扬声器', run: () => openExtras('reverse-audio') },
      { key: 'cache-clean', title: '缓存清理与自动清理', sub: '查看并清理临时缓存与自动清理策略', icon: 'i-folder', kw: 'cache clean huancun 缓存 清理 自动清理 存储', run: () => openSettings('storage') },
      { key: 'settings', title: '设置', sub: '壁纸、主题色、托盘、更新与侧边栏', icon: 'i-settings', kw: 'settings shezhi 设置 壁纸 主题 暗色 亮色 更新 侧边栏', run: () => openSettings() },
      { key: 'logs', title: '运行日志', sub: '协议日志与连通性调试', icon: 'i-log', kw: 'logs rizhi 日志 调试 报错', run: () => navTo('logs') },
    ];

    function computeHeroArtGeometry({ formFactor = '', foldState = '', widthPixels = 0, heightPixels = 0, isPad = false } = {}) {
      const w = Number(widthPixels) || 0;
      const h = Number(heightPixels) || 0;
      const hasDims = w > 0 && h > 0;
      const rawRatio = hasDims ? Math.max(w, h) / Math.min(w, h) : 0;

      let form = String(formFactor || '').trim().toLowerCase();
      if (!form) form = isPad ? 'pad' : 'phone';
      let fs = String(foldState || '').trim().toLowerCase();
      if (form === 'fold' && !fs) {
        fs = (hasDims && rawRatio > 1.38) ? 'closed' : 'open';
      }

      if (form === 'pad') {
        const r = Math.max(1.22, Math.min(1.88, rawRatio || 1.48));
        const maxW = 236;
        const maxH = 164;
        let width = maxW;
        let height = Math.round(width / r);
        if (height > maxH) {
          height = maxH;
          width = Math.round(height * r);
        }
        return { form: 'pad', foldState: '', width, height, radius: 18 };
      }

      if (form === 'fold' && fs === 'open') {
        const r = Math.max(1.0, Math.min(1.36, rawRatio || 1.13));
        const maxH = 196;
        const maxW = 212;
        let height = maxH;
        let width = Math.round(height / r);
        if (width > maxW) {
          width = maxW;
          height = Math.round(width * r);
        }
        return { form: 'fold-open', foldState: 'open', width, height, radius: 18 };
      }

      if (form === 'fold' && fs === 'closed') {
        const r = Math.max(1.85, Math.min(2.45, rawRatio || 2.34));
        const height = 204;
        const width = Math.round(Math.max(80, Math.min(114, height / r)));
        return { form: 'fold-closed', foldState: 'closed', width, height, radius: 22 };
      }

      if (form === 'flip') {
        const r = Math.max(2.05, Math.min(2.45, rawRatio || 2.33));
        const height = 204;
        const width = Math.round(Math.max(80, Math.min(112, height / r)));
        return { form: 'flip', foldState: fs || 'open', width, height, radius: 22 };
      }

      const r = Math.max(1.75, Math.min(2.45, rawRatio || 2.15));
      const height = 204;
      const width = Math.round(Math.max(82, Math.min(124, height / r)));
      return { form: 'phone', foldState: '', width, height, radius: 22 };
    }

    function renderHeroArt(art, { effOk = false, isPad = false, deviceInfo = {} } = {}) {
      if (!art) return;
      const d = deviceInfo || {};
      const geo = computeHeroArtGeometry({
        formFactor: d.formFactor || '',
        foldState: d.foldState || '',
        widthPixels: d.widthPixels || 0,
        heightPixels: d.heightPixels || 0,
        isPad,
      });
      art.classList.toggle('off', !effOk);
      art.classList.toggle('pad', geo.form === 'pad');
      art.classList.toggle('fold-open', geo.form === 'fold-open');
      art.classList.toggle('fold-closed', geo.form === 'fold-closed');
      art.classList.toggle('flip', geo.form === 'flip');
      art.setAttribute('data-form', geo.form);
      art.style.width = `${geo.width}px`;
      art.style.height = `${geo.height}px`;
      art.style.borderRadius = geo.form === 'fold-closed' ? '10px 22px 22px 10px' : `${geo.radius}px`;
      const screenEl = art.querySelector('i');
      if (screenEl) {
        const innerR = Math.max(8, geo.radius - 5);
        screenEl.style.borderRadius = geo.form === 'fold-closed' ? '5px 17px 17px 5px' : `${innerR}px`;
      }
    }

    const GLOBAL_SLASH_COMMANDS = [
      { cmd: '/debug on', title: '开启调试模式', sub: '开启日志显示和演示模式', kw: 'debug on 调试 日志 演示 开启', tag: '回车执行' },
      { cmd: '/debug off', title: '关闭调试模式', sub: '关闭日志显示和演示模式', kw: 'debug off 调试 日志 演示 关闭', tag: '回车执行' },
      { cmd: '/device add phone', title: '添加演示手机', sub: '在首页新增一台直板手机（默认 20:9）测试比例样式', kw: 'device add phone 演示 手机 直板 添加', tag: '回车执行' },
      { cmd: '/device add pad', title: '添加演示平板', sub: '在首页新增一台平板（默认 3:2）测试比例样式', kw: 'device add pad 演示 平板 添加', tag: '回车执行' },
      { cmd: '/device add fold "fold on"', title: '添加演示大折叠（展开）', sub: '测试大折叠屏展开内屏款式与中轴折痕', kw: 'device add fold on 演示 折叠屏 展开 大折叠', tag: '回车执行' },
      { cmd: '/device add fold "fold off"', title: '添加演示大折叠（折叠）', sub: '测试大折叠屏合上外屏与左侧铰链脊线款式', kw: 'device add fold off 演示 折叠屏 折叠 合上', tag: '回车执行' },
      { cmd: '/device add flip', title: '添加演示小折叠', sub: '测试上下小折叠屏款式与横向折痕', kw: 'device add flip 演示 小折叠', tag: '回车执行' },
      { cmd: '/device remove all', title: '移除全部演示设备', sub: '清理所有通过 /device add 添加的演示设备', kw: 'device remove all 移除 清空 删除 演示 设备', tag: '回车执行' },
      { cmd: '/restart', title: '重启软件', sub: '重新启动 vivo 轻连主程序', kw: 'restart 重启', tag: '回车执行' },
      { cmd: '/restart all', title: '重启全部组件与依赖', sub: '断开设备并重启 ADB / 本地服务 / 鉴权桥接后重启软件', kw: 'restart all 全部 组件 依赖 重启 adb', tag: '回车执行' },
      { cmd: '/disconnect', title: '断开所有设备', sub: '断开全部已连接设备与无线 ADB，并暂时停止自动连接', kw: 'disconnect 断开 所有 设备 停止自动连接', tag: '回车执行' },
      { cmd: '/factory reset', title: '恢复出厂默认', sub: '恢复默认设置并清除所有缓存（保留已传输文件，需确认）', kw: 'factory reset 出厂 重置 恢复默认 清除缓存', tag: '需确认', danger: true },
      { cmd: '/update', title: '检查更新', sub: '立刻连接 GitHub Releases 检查一次新版本', kw: 'update 更新 检查版本', tag: '回车执行' },
    ];

    function isSlashCommandQuery(raw) {
      return String(raw || '').trimStart().startsWith('/');
    }

    function matchSlashCommands(raw) {
      const norm = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (!norm.startsWith('/')) return [];
      if (norm === '/') return GLOBAL_SLASH_COMMANDS.slice();
      const body = norm.slice(1).trim();
      if (!body) return GLOBAL_SLASH_COMMANDS.slice();
      const parts = body.split(' ').filter(Boolean);
      return GLOBAL_SLASH_COMMANDS.filter((c) => {
        const hay = `${c.cmd} ${c.title} ${c.sub} ${c.kw}`.toLowerCase();
        return c.cmd.toLowerCase().startsWith(norm) || parts.every((p) => hay.includes(p));
      });
    }

    function openFactoryResetModal() {
      const btn = document.getElementById('btnConfirmFactoryReset');
      if (btn) { btn.disabled = false; btn.textContent = '确认恢复出厂默认'; }
      openModalEl('factoryResetModal');
    }

    function closeFactoryResetModal() {
      closeModalEl('factoryResetModal');
    }

    async function confirmFactoryReset() {
      const btn = document.getElementById('btnConfirmFactoryReset');
      if (btn) { btn.disabled = true; btn.textContent = '正在重置…'; }
      try {
        const res = await api('/api/app/command/factory-reset', 'POST', { confirm: true });
        try { localStorage.clear(); } catch (_) {}
        try { sessionStorage.clear(); } catch (_) {}
        closeFactoryResetModal();
        showToast('已恢复默认并清除缓存（已传输文件已保留），即将重启…', '', null, 'success', 4000);
        if (!res || !res.restarting) {
          setTimeout(() => { window.location.reload(); }, 600);
        }
      } catch (err) {
        if (btn) { btn.disabled = false; btn.textContent = '确认恢复出厂默认'; }
        showErrorToast('恢复出厂默认失败', err);
      }
    }

    function parseDeviceSlashCommand(rawCmd) {
      const normalized = String(rawCmd || '')
        .trim()
        .replace(/[\u201C\u201D\u2018\u2019]/g, '"')
        .replace(/\s+/g, ' ');
      const lower = normalized.toLowerCase();
      if (/^\/device\s+remove\s+all$/.test(lower)) {
        return { action: 'remove', target: 'all' };
      }
      const addMatch = lower.match(/^\/device\s+add\s+(phone|pad|fold|flip)(?:\s+(?:"([^"]+)"|'([^']+)'|(\S+(?:\s+(?:on|off))?)))?(?:\s+(\d+(?:\.\d+)?[:x/]\d+(?:\.\d+)?))?$/i);
      if (!addMatch) return null;
      const kind = addMatch[1].toLowerCase();
      const arg = String(addMatch[2] || addMatch[3] || addMatch[4] || '').trim().toLowerCase();
      let ratio = addMatch[5] || '';
      let foldState = '';
      if (/^\d+(?:\.\d+)?[:x/]\d+(?:\.\d+)?$/.test(arg)) {
        ratio = arg;
      } else if (kind === 'fold' || kind === 'flip') {
        if (/off|close|closed/.test(arg)) foldState = 'closed';
        else if (/on|open|opened/.test(arg)) foldState = 'open';
        else foldState = 'open';
      }
      return { action: 'add', kind, foldState, ratio };
    }

    async function executeSlashCommand(rawCmd) {
      const devPayload = parseDeviceSlashCommand(rawCmd);
      if (devPayload) {
        try {
          const res = await api('/api/app/command/demo-device', 'POST', devPayload);
          if (res && res.connections && typeof renderConnections === 'function') {
            renderConnections(res.connections);
          }
          if (res && res.activeSlot && typeof switchActiveSlot === 'function') {
            switchActiveSlot(res.activeSlot);
          }
          if (typeof navTo === 'function') navTo('home');
          if (devPayload.action === 'remove') {
            const cnt = (res && Array.isArray(res.removedSlots)) ? res.removedSlots.length : 0;
            showToast(cnt > 0 ? `已移除 ${cnt} 台演示设备` : '当前没有演示设备可移除', '', null, 'success', 3000);
          } else {
            const name = (res && res.device && res.device.mobileDeviceName) || devPayload.kind;
            showToast(`已添加演示设备：${name}`, '', null, 'success', 3000);
          }
        } catch (err) {
          showErrorToast('执行 /device 命令失败', err);
        }
        return true;
      }
      const norm = String(rawCmd || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (norm === '/debug on' || norm === '/debug off') {
        const on = norm === '/debug on';
        try { localStorage.setItem('vivo_show_logs', on ? '1' : '0'); } catch (_) {}
        const nextVis = { ...(typeof getEffectiveSidebarVisible === 'function' ? getEffectiveSidebarVisible() : {}), logs: on };
        try {
          const res = await api('/api/app/prefs', 'POST', { demoMode: on, sidebarVisible: nextVis });
          if (res && res.prefs) applyAppPrefs(res.prefs);
          if (typeof applySidebarVisibility === 'function') applySidebarVisibility();
          if (typeof syncDemoModeState === 'function') syncDemoModeState({ forceRefresh: true });
          showToast(on ? '已开启调试模式（日志显示 + 演示模式）' : '已关闭调试模式（日志显示 + 演示模式）', '', null, 'success', 3500);
        } catch (err) {
          showErrorToast('切换调试模式失败', err);
        }
        return true;
      }
      if (norm === '/restart' || norm === '/restart all') {
        const mode = norm === '/restart all' ? 'all' : 'app';
        showToast(mode === 'all' ? '正在重启所有组件与依赖…' : '正在重启软件…', '', null, 'info', 4000);
        try {
          const res = await api('/api/app/command/restart', 'POST', { mode });
          if (res && !res.restarting) {
            const detail = Array.isArray(res.steps) && res.steps.length ? res.steps.join('；') : '当前运行环境不支持自动拉起主进程';
            showToast(mode === 'all' ? `组件重启完成：${detail}` : `已处理重启指令：${detail}`, '', null, 'info', 5000);
          }
        } catch (err) {
          showErrorToast('重启失败', err);
        }
        return true;
      }
      if (norm === '/disconnect') {
        state.autoConnectSuspended = true;
        try {
          const res = await api('/api/app/command/disconnect-all', 'POST', {});
          if (res && res.connections && typeof renderConnections === 'function') {
            renderConnections(res.connections);
          }
          showToast('已断开所有设备，并暂时停止自动连接', '', null, 'success', 4000);
        } catch (err) {
          showErrorToast('断开所有设备失败', err);
        }
        return true;
      }
      if (norm === '/factory reset') {
        openFactoryResetModal();
        return true;
      }
      if (norm === '/update') {
        await checkAppUpdate({ notifyToast: true });
        return true;
      }
      showToast(`未知命令：${rawCmd}（输入 / 查看可用命令）`, '', null, 'warn', 3500);
      return false;
    }

    const globalSearchState = {
      open: false,
      query: '',
      slashMode: false,
      tab: 'all',
      activeIndex: 0,
      seq: 0,
      debounceTimer: null,
      loadingDevices: false,
      syncing: false,
      flatItems: [],
      results: { actions: [], notes: [], docs: [], files: [], calendar: [], recorder: [], album: [], commands: [] },
      meta: { cachedCounts: { notes: 0, docs: 0, calendar: 0, recorder: 0 }, connectedSlots: [], deviceWarnings: [] },
    };

    function _gsTokens(q) {
      return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    }

    function _gsHighlight(text, q) {
      const raw = String(text || '');
      const tokens = _gsTokens(q);
      if (!tokens.length || !raw) return escapeHtml(raw);
      const escapedTokens = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length);
      const re = new RegExp(`(${escapedTokens.join('|')})`, 'gi');
      let out = '';
      let last = 0;
      let m;
      while ((m = re.exec(raw)) !== null) {
        if (m.index > last) out += escapeHtml(raw.slice(last, m.index));
        out += `<mark>${escapeHtml(m[0])}</mark>`;
        last = m.index + m[0].length;
        if (m[0].length === 0) re.lastIndex += 1;
      }
      if (last < raw.length) out += escapeHtml(raw.slice(last));
      return out;
    }

    function _gsMatchAll(haystack, tokens) {
      if (!tokens.length) return true;
      const lower = String(haystack || '').toLowerCase();
      return tokens.every((t) => lower.includes(t));
    }

    function _gsFormatDateShort(ts) {
      const n = Number(ts || 0);
      if (!n) return '';
      const d = new Date(n < 1e12 ? n * 1000 : n);
      if (Number.isNaN(d.getTime())) return '';
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${d.getFullYear()}-${mm}-${dd}`;
    }

    function _gsComputeLocalInstant(q) {
      const tokens = _gsTokens(q);
      const availActions = GLOBAL_SEARCH_ACTIONS.filter((a) => !a.check || a.check());
      const actions = tokens.length
        ? availActions.filter((a) => _gsMatchAll(`${a.title} ${a.sub} ${a.kw}`, tokens)).slice(0, 8)
        : availActions.slice(0, 6);

      if (!tokens.length) {
        return { actions, notes: [], docs: [], calendar: [], recorder: [], album: [] };
      }

      const rawNotesList = (state.notes && Array.isArray(state.notes.notes) && state.notes.notes.length)
        ? state.notes.notes
        : (state.notes && Array.isArray(state.notes.items) ? state.notes.items : []);
      const notes = rawNotesList
        .filter((n) => n && _gsMatchAll(`${n.titleText || n.title || ''} ${n.previewText || ''}`, tokens))
        .slice(0, 12)
        .map((n) => ({
          guid: String(n.guid || ''),
          title: String(n.titleText || n.title || '无标题笔记'),
          snippet: String(n.previewText || ''),
          updateTime: Number(n.updateTime || n.contentUpdateTime || n.createTime || 0),
        }));

      const docs = (state.docs && Array.isArray(state.docs.documents) ? state.docs.documents : [])
        .filter((d) => d && _gsMatchAll(`${d.fileName || d.name || ''} ${d.docType || ''} ${d.displayExt || ''}`, tokens))
        .slice(0, 12)
        .map((d) => ({
          guid: String(d.guid || ''),
          fileName: String(d.fileName || d.name || '未命名文档'),
          docType: String(d.docType || 'other'),
          displayExt: String(d.displayExt || ''),
          documentSize: Number(d.documentSize || 0),
          sortTime: Number(d.sortTime || 0),
        }));

      const calendar = (state.calendar && Array.isArray(state.calendar.events) ? state.calendar.events : [])
        .filter((ev) => ev && _gsMatchAll(`${ev.title || ''} ${ev.location || ''} ${ev.description || ''}`, tokens))
        .slice(0, 12)
        .map((ev) => ({
          guid: String(ev.guid || ''),
          title: String(ev.title || '(无标题日程)'),
          location: String(ev.location || ''),
          snippet: String(ev.description || ev.location || ''),
          startTime: Number(ev.startTime || ev.dtstart || 0),
        }));

      const recorder = (state.recorder && Array.isArray(state.recorder.items) ? state.recorder.items : [])
        .filter((r) => r && _gsMatchAll(`${r.title || ''} ${r.fileName || ''} ${r.deviceName || ''}`, tokens))
        .slice(0, 12)
        .map((r) => ({
          id: String(r.id || r.localId || r.filePath || r.fileName || ''),
          title: String(r.title || r.fileName || '录音'),
          fileName: String(r.fileName || ''),
          filePath: String(r.filePath || ''),
          slot: String(r.slot || ''),
          source: String(r.source || 'device'),
          fileSize: Number(r.fileSize || r.size || 0),
          modifiedAt: Number(r.modifiedAt || 0),
        }));

      const album = (state.album && Array.isArray(state.album.items) ? state.album.items : [])
        .filter((it) => it && _gsMatchAll(`${it.name || it.fileName || ''} ${it.folderName || it.bucket || ''} ${it.path || ''}`, tokens))
        .slice(0, 10)
        .map((it) => ({
          name: String(it.name || it.fileName || ''),
          path: String(it.path || it.filePath || ''),
          folderName: String(it.folderName || it.bucket || ''),
          folderKey: String(it.folderKey || 'all'),
          slot: String(it.slot || (state.album && state.album.loadedSlot) || (state.connections && state.connections.activeSlot) || 'phone'),
          size: Number(it.size || it.fileSize || 0),
          mtime: Number(it.mtime || it.modifyTime || 0),
        }));

      return { actions, notes, docs, calendar, recorder, album };
    }

    function openGlobalSearch() {
      const panel = document.getElementById('globalSearchPanel');
      const backdrop = document.getElementById('globalSearchBackdrop');
      const input = document.getElementById('globalSearchInput');
      const wrap = document.getElementById('globalSearchWrap');
      if (!panel || !backdrop) return;
      if (typeof closeMusicIsland === 'function') closeMusicIsland();
      globalSearchState.open = true;
      panel.classList.add('open');
      backdrop.classList.add('open');
      if (wrap) wrap.classList.add('search-focused');
      const q = input ? String(input.value || '') : globalSearchState.query;
      runGlobalSearch(q);
    }

    function closeGlobalSearch() {
      const panel = document.getElementById('globalSearchPanel');
      const backdrop = document.getElementById('globalSearchBackdrop');
      const wrap = document.getElementById('globalSearchWrap');
      globalSearchState.open = false;
      _clearGlobalSearchGhost();
      if (panel) panel.classList.remove('open');
      if (backdrop) backdrop.classList.remove('open');
      if (wrap) wrap.classList.remove('search-focused');
      if (globalSearchState.debounceTimer) {
        clearTimeout(globalSearchState.debounceTimer);
        globalSearchState.debounceTimer = null;
      }
    }

    function clearGlobalSearch() {
      const input = document.getElementById('globalSearchInput');
      if (input) {
        input.value = '';
        input.focus();
      }
      globalSearchState.tab = 'all';
      runGlobalSearch('');
    }

    function _clearGlobalSearchGhost() {
      if (globalSearchState._ghostTimer) {
        clearTimeout(globalSearchState._ghostTimer);
        globalSearchState._ghostTimer = null;
      }
      const stageEl = document.getElementById('globalSearchResultsStage');
      if (stageEl) {
        stageEl.querySelectorAll('.gs-results-ghost').forEach((el) => el.remove());
      }
    }

    function setGlobalSearchTab(tabKey) {
      const nextTab = tabKey || 'all';
      const prevTab = globalSearchState.tab || 'all';
      const prevIdx = GLOBAL_SEARCH_TABS.findIndex((t) => t.key === prevTab);
      const nextIdx = GLOBAL_SEARCH_TABS.findIndex((t) => t.key === nextTab);
      _clearGlobalSearchGhost();
      const canSlide = prevIdx !== -1 && nextIdx !== -1 && prevIdx !== nextIdx
        && !(typeof isMotionReduced === 'function' && isMotionReduced());
      const stageEl = document.getElementById('globalSearchResultsStage');
      const resEl = document.getElementById('globalSearchResults');
      if (canSlide && stageEl && resEl && resEl.innerHTML.trim()) {
        const prevScrollTop = resEl.scrollTop;
        const ghost = resEl.cloneNode(true);
        ghost.removeAttribute('id');
        ghost.setAttribute('aria-hidden', 'true');
        ghost.querySelectorAll('[data-gs-idx],[onclick]').forEach((el) => {
          el.removeAttribute('data-gs-idx');
          el.removeAttribute('onclick');
        });
        const outCls = nextIdx > prevIdx ? 'gs-slide-out-left' : 'gs-slide-out-right';
        ghost.className = `gs-results gs-results-ghost ${outCls}`;
        stageEl.appendChild(ghost);
        ghost.scrollTop = prevScrollTop;
        const removeGhost = () => {
          if (globalSearchState._ghostTimer) {
            clearTimeout(globalSearchState._ghostTimer);
            globalSearchState._ghostTimer = null;
          }
          if (ghost.isConnected) ghost.remove();
        };
        ghost.addEventListener('animationend', removeGhost, { once: true });
        globalSearchState._ghostTimer = setTimeout(removeGhost, 320);
      }
      globalSearchState.tab = nextTab;
      globalSearchState.activeIndex = 0;
      renderGlobalSearchPanel();
      if (canSlide && resEl) {
        resEl.scrollTop = 0;
        const inCls = nextIdx > prevIdx ? 'gs-slide-right' : 'gs-slide-left';
        resEl.classList.remove('gs-slide-right', 'gs-slide-left');
        void resEl.offsetWidth;
        resEl.classList.add(inCls);
      }
    }

    function runGlobalSearch(rawQuery) {
      const q = String(rawQuery || '');
      globalSearchState.query = q;
      _clearGlobalSearchGhost();
      const clearBtn = document.getElementById('globalSearchClearBtn');
      const kbd = document.getElementById('globalSearchKbd');
      const trimmed = q.trim();
      if (clearBtn) clearBtn.style.display = trimmed ? 'inline-flex' : 'none';
      if (kbd) kbd.style.display = trimmed ? 'none' : '';

      if (globalSearchState.debounceTimer) {
        clearTimeout(globalSearchState.debounceTimer);
        globalSearchState.debounceTimer = null;
      }

      if (isSlashCommandQuery(q)) {
        globalSearchState.slashMode = true;
        globalSearchState.loadingDevices = false;
        globalSearchState.results = {
          actions: [],
          notes: [],
          docs: [],
          files: [],
          calendar: [],
          recorder: [],
          album: [],
          commands: matchSlashCommands(q),
        };
        globalSearchState.activeIndex = 0;
        renderGlobalSearchPanel();
        return;
      }

      globalSearchState.slashMode = false;
      const instant = _gsComputeLocalInstant(trimmed);
      globalSearchState.results = {
        actions: instant.actions,
        notes: instant.notes,
        docs: instant.docs,
        files: trimmed ? (globalSearchState.results.files || []) : [],
        calendar: instant.calendar,
        recorder: instant.recorder,
        album: instant.album,
        commands: [],
      };
      globalSearchState.activeIndex = 0;
      renderGlobalSearchPanel();

      if (!trimmed || isDemoMode()) {
        globalSearchState.loadingDevices = false;
        globalSearchState.results.files = [];
        renderGlobalSearchPanel();
        return;
      }

      const seq = ++globalSearchState.seq;
      const hasConn = state.connections && (
        (state.connections.phone && state.connections.phone.status === 'connected') ||
        (state.connections.pad && state.connections.pad.status === 'connected')
      );
      globalSearchState.loadingDevices = Boolean(hasConn);
      renderGlobalSearchPanel();

      globalSearchState.debounceTimer = setTimeout(async () => {
        globalSearchState.debounceTimer = null;
        try {
          const res = await api(`/api/search/global?q=${encodeURIComponent(trimmed)}&limit=12`);
          if (seq !== globalSearchState.seq || !res || !res.ok) return;
          const r = res.results || {};
          globalSearchState.results = {
            actions: instant.actions,
            notes: Array.isArray(r.notes) && r.notes.length ? r.notes : instant.notes,
            docs: Array.isArray(r.docs) && r.docs.length ? r.docs : instant.docs,
            files: Array.isArray(r.files) ? r.files : [],
            calendar: Array.isArray(r.calendar) && r.calendar.length ? r.calendar : instant.calendar,
            recorder: Array.isArray(r.recorder) && r.recorder.length ? r.recorder : instant.recorder,
            album: instant.album,
          };
          if (res.meta) globalSearchState.meta = res.meta;
        } catch (_) {
          // keep local instant results on transient failure
        } finally {
          if (seq === globalSearchState.seq) {
            globalSearchState.loadingDevices = false;
            renderGlobalSearchPanel();
          }
        }
      }, 200);
    }

    function _gsBuildCounts() {
      const r = globalSearchState.results || {};
      const counts = {
        actions: (r.actions || []).length,
        notes: (r.notes || []).length,
        docs: (r.docs || []).length,
        files: (r.files || []).length,
        calendar: (r.calendar || []).length,
        recorder: (r.recorder || []).length,
        album: (r.album || []).length,
      };
      counts.all = counts.actions + counts.notes + counts.docs + counts.files + counts.calendar + counts.recorder + counts.album;
      return counts;
    }

    function renderGlobalSearchPanel() {
      const tabsEl = document.getElementById('globalSearchTabs');
      const resEl = document.getElementById('globalSearchResults');
      const statusEl = document.getElementById('globalSearchStatus');
      const syncBtn = document.getElementById('globalSearchSyncBtn');
      if (!tabsEl || !resEl) return;

      const q = globalSearchState.query.trim();
      if (globalSearchState.slashMode) {
        tabsEl.style.display = 'none';
        if (syncBtn) syncBtn.style.display = 'none';
        const cmds = (globalSearchState.results && globalSearchState.results.commands) || [];
        const flatCmds = [];
        let cmdHtml = '';
        if (cmds.length > 0) {
          cmdHtml = `<div class="gs-group-title"><span>快捷命令</span><span>${cmds.length}</span></div>` + cmds.map((item) => {
            const idx = flatCmds.length;
            flatCmds.push({ kind: 'commands', item });
            const isAct = idx === globalSearchState.activeIndex;
            return `
              <div class="gs-item ${isAct ? 'active' : ''}" data-gs-idx="${idx}" onclick="activateGlobalSearchItem(${idx})">
                <span class="gs-cmd-pill ${item.danger ? 'danger' : ''}">${escapeHtml(item.cmd)}</span>
                <div class="gs-item-body">
                  <div class="gs-item-title">${escapeHtml(item.title)}</div>
                  <div class="gs-item-sub">${escapeHtml(item.sub)}</div>
                </div>
                <span class="gs-item-meta">${escapeHtml(item.tag || '回车执行')}</span>
              </div>
            `;
          }).join('');
        } else {
          cmdHtml = `<div class="gs-empty">未找到匹配的命令「${escapeHtml(q)}」<br/><span style="font-size:11.5px; opacity:.78;">输入 <code>/</code> 查看全部可用命令。</span></div>`;
        }
        globalSearchState.flatItems = flatCmds;
        if (globalSearchState.activeIndex >= flatCmds.length) globalSearchState.activeIndex = Math.max(0, flatCmds.length - 1);
        resEl.innerHTML = cmdHtml;
        if (statusEl) statusEl.textContent = '命令模式 · 回车执行 · ↑↓ 选择 · Esc 取消';
        return;
      }
      tabsEl.style.display = '';
      const counts = _gsBuildCounts();
      const activeTab = globalSearchState.tab || 'all';
      tabsEl.innerHTML = '<div id="gsTabsIndicator" class="ui-slide-indicator gs-ind" aria-hidden="true"></div>' + GLOBAL_SEARCH_TABS.map((t) => `
        <button type="button" class="gs-tab ${activeTab === t.key ? 'active' : ''}" onclick="setGlobalSearchTab('${t.key}')">
          <span>${t.label}</span>
          ${q || t.key === 'actions' ? `<span class="gs-tab-cnt">${counts[t.key] || 0}</span>` : ''}
        </button>
      `).join('');
      syncGlobalSearchTabIndicator();

      const flat = [];
      const pushGroup = (key, title, list, renderRow) => {
        if (activeTab !== 'all' && activeTab !== key) return '';
        if (!list.length) return '';
        const rows = list.map((item) => {
          const idx = flat.length;
          flat.push({ kind: key, item });
          const isAct = idx === globalSearchState.activeIndex;
          return renderRow(item, idx, isAct);
        }).join('');
        return `<div class="gs-group-title"><span>${title}</span><span>${list.length}</span></div>${rows}`;
      };

      const r = globalSearchState.results || {};
      let html = '';
      html += pushGroup('actions', '快捷功能', r.actions || [], (item, idx, isAct) => `
        <div class="gs-item ${isAct ? 'active' : ''}" data-gs-idx="${idx}" onclick="activateGlobalSearchItem(${idx})">
          <span class="gs-item-ic"><svg class="ic"><use href="#${item.icon}"/></svg></span>
          <div class="gs-item-body">
            <div class="gs-item-title">${_gsHighlight(item.title, q)}</div>
            <div class="gs-item-sub">${_gsHighlight(item.sub, q)}</div>
          </div>
          <span class="gs-item-meta">跳转</span>
        </div>
      `);
      html += pushGroup('notes', '原子笔记', r.notes || [], (item, idx, isAct) => `
        <div class="gs-item ${isAct ? 'active' : ''}" data-gs-idx="${idx}" onclick="activateGlobalSearchItem(${idx})">
          <span class="gs-item-ic"><svg class="ic"><use href="#i-note"/></svg></span>
          <div class="gs-item-body">
            <div class="gs-item-title">${_gsHighlight(item.title, q)}</div>
            <div class="gs-item-sub">${_gsHighlight(item.snippet || '原子笔记条目', q)}</div>
          </div>
          <span class="gs-item-meta">${escapeHtml(_gsFormatDateShort(item.updateTime))}</span>
        </div>
      `);
      html += pushGroup('docs', '云端文档', r.docs || [], (item, idx, isAct) => {
        const typeCls = ['pdf', 'word', 'excel', 'ppt', 'txt'].includes(item.docType) ? item.docType : 'other';
        const badgeTxt = item.displayExt ? item.displayExt.slice(0, 4) : String(item.docType || 'DOC').toUpperCase().slice(0, 4);
        return `
        <div class="gs-item ${isAct ? 'active' : ''}" data-gs-idx="${idx}" onclick="activateGlobalSearchItem(${idx})">
          <span class="doc-type-badge ${typeCls}">${escapeHtml(badgeTxt)}</span>
          <div class="gs-item-body">
            <div class="gs-item-title">${_gsHighlight(item.fileName, q)}</div>
            <div class="gs-item-sub">${escapeHtml(formatBytes(item.documentSize || 0))}${item.sortTime ? ` · ${escapeHtml(_gsFormatDateShort(item.sortTime))}` : ''}</div>
          </div>
          <span class="gs-item-meta">打开</span>
        </div>
        `;
      });
      html += pushGroup('files', '设备文件', r.files || [], (item, idx, isAct) => {
        const dlUrl = !item.isDir && item.path ? `/api/fm/download?slot=${encodeURIComponent(item.slot)}&path=${encodeURIComponent(item.path)}` : '';
        const subPathHtml = item.path ? ` · ${_gsHighlight(item.path, q)}` : '';
        return `
        <div class="gs-item ${isAct ? 'active' : ''}" data-gs-idx="${idx}" onclick="activateGlobalSearchItem(${idx})">
          <span class="gs-item-ic"><svg class="ic"><use href="#${item.slot === 'pad' ? 'i-tablet' : 'i-phone'}"/></svg></span>
          <div class="gs-item-body">
            <div class="gs-item-title">${_gsHighlight(item.name, q)}</div>
            <div class="gs-item-sub">${escapeHtml(isDemoMode() ? slotName(item.slot) : (item.deviceName || slotName(item.slot)))}${subPathHtml}</div>
          </div>
          <span class="gs-item-meta">
            ${item.isDir
              ? `<span>文件夹</span><button type="button" class="gs-quick-btn" onclick="event.stopPropagation();activateGlobalSearchItem(${idx})">进入</button>`
              : `<span>${escapeHtml(formatBytes(item.size || 0))}</span><button type="button" class="gs-quick-btn" onclick="event.stopPropagation();activateGlobalSearchItem(${idx})">跳转到</button>${dlUrl ? `<a class="gs-quick-btn" href="${dlUrl}" download onclick="event.stopPropagation()">下载</a>` : ''}`}
          </span>
        </div>
        `;
      });
      html += pushGroup('calendar', '日历日程', r.calendar || [], (item, idx, isAct) => `
        <div class="gs-item ${isAct ? 'active' : ''}" data-gs-idx="${idx}" onclick="activateGlobalSearchItem(${idx})">
          <span class="gs-item-ic"><svg class="ic"><use href="#i-cal"/></svg></span>
          <div class="gs-item-body">
            <div class="gs-item-title">${_gsHighlight(item.title, q)}</div>
            <div class="gs-item-sub">${_gsHighlight(item.snippet || item.location || '日历日程', q)}</div>
          </div>
          <span class="gs-item-meta">${escapeHtml(_gsFormatDateShort(item.startTime))}</span>
        </div>
      `);
      html += pushGroup('recorder', '录音机', r.recorder || [], (item, idx, isAct) => `
        <div class="gs-item ${isAct ? 'active' : ''}" data-gs-idx="${idx}" onclick="activateGlobalSearchItem(${idx})">
          <span class="gs-item-ic"><svg class="ic"><use href="#i-mic"/></svg></span>
          <div class="gs-item-body">
            <div class="gs-item-title">${_gsHighlight(item.title, q)}</div>
            <div class="gs-item-sub">${escapeHtml(item.source === 'cloud' ? '云端录音' : slotName(item.slot || 'phone'))} · ${_gsHighlight(item.fileName || '', q)}</div>
          </div>
          <span class="gs-item-meta">${escapeHtml(formatBytes(item.fileSize || 0))}</span>
        </div>
      `);
      html += pushGroup('album', '设备相册', r.album || [], (item, idx, isAct) => `
        <div class="gs-item ${isAct ? 'active' : ''}" data-gs-idx="${idx}" onclick="activateGlobalSearchItem(${idx})">
          <span class="gs-item-ic"><svg class="ic"><use href="#i-photo"/></svg></span>
          <div class="gs-item-body">
            <div class="gs-item-title">${_gsHighlight(item.name, q)}</div>
            <div class="gs-item-sub">${escapeHtml(item.folderName || '相册')} · ${escapeHtml(slotName(item.slot || 'phone'))}</div>
          </div>
          <span class="gs-item-meta">${escapeHtml(formatBytes(item.size || 0))}</span>
        </div>
      `);

      globalSearchState.flatItems = flat;
      if (globalSearchState.activeIndex >= flat.length) globalSearchState.activeIndex = Math.max(0, flat.length - 1);

      if (!html) {
        if (q) {
          html = `<div class="gs-empty">${globalSearchState.loadingDevices ? '正在搜索已连接设备文件...' : `未找到与「${escapeHtml(q)}」匹配的结果`}<br/><span style="font-size:11.5px; opacity:.78;">提示：云端笔记/文档/日程需先同步一次；设备文件需保持手机或平板在线。</span></div>`;
        } else {
          html = `<div class="gs-empty">输入关键词即可跨模块搜索笔记、文档、日程、录音、相册与已连接设备文件。</div>`;
        }
      }
      resEl.innerHTML = html;

      if (statusEl) {
        if (globalSearchState.loadingDevices) {
          statusEl.textContent = '正在搜索已连接设备文件...';
        } else if (globalSearchState.syncing) {
          statusEl.textContent = '正在同步云端索引...';
        } else if (q) {
          const warnCount = (globalSearchState.meta && Array.isArray(globalSearchState.meta.deviceWarnings)) ? globalSearchState.meta.deviceWarnings.length : 0;
          statusEl.textContent = warnCount ? `共 ${counts.all} 项（${warnCount} 台设备搜索超时或失败）` : `共找到 ${counts.all} 项`;
        } else {
          statusEl.textContent = '本地缓存 + 已连接设备';
        }
      }

      if (syncBtn) {
        const loggedIn = Boolean(state.account && state.account.loggedIn);
        const cc = (globalSearchState.meta && globalSearchState.meta.cachedCounts) || {};
        const localEmpty = (
          !(state.notes && state.notes.items && state.notes.items.length) &&
          !(state.docs && state.docs.documents && state.docs.documents.length) &&
          !(state.calendar && state.calendar.events && state.calendar.events.length) &&
          !cc.notes && !cc.docs && !cc.calendar
        );
        syncBtn.style.display = loggedIn && localEmpty ? '' : 'none';
        syncBtn.disabled = globalSearchState.syncing;
      }
    }

    async function syncGlobalSearchCloudIndex() {
      if (globalSearchState.syncing || !state.account || !state.account.loggedIn) return;
      globalSearchState.syncing = true;
      renderGlobalSearchPanel();
      try {
        await Promise.allSettled([
          typeof syncNotes === 'function' ? syncNotes(true) : Promise.resolve(),
          typeof syncDocs === 'function' ? syncDocs(false) : Promise.resolve(),
          typeof syncCalendar === 'function' ? syncCalendar(true) : Promise.resolve(),
        ]);
        showToast('云端搜索索引已同步', '', null, 'success');
      } finally {
        globalSearchState.syncing = false;
        runGlobalSearch(globalSearchState.query);
      }
    }

    async function activateGlobalSearchItem(idx) {
      const entry = globalSearchState.flatItems[idx];
      if (!entry) return;
      const { kind, item } = entry;
      closeGlobalSearch();
      const input = document.getElementById('globalSearchInput');
      if (input) input.blur();

      if (kind === 'commands') {
        if (input) input.value = '';
        globalSearchState.query = '';
        globalSearchState.slashMode = false;
        if (item && item.cmd) executeSlashCommand(item.cmd);
        return;
      }
      if (kind === 'actions') {
        if (item && typeof item.run === 'function') item.run();
        return;
      }
      if (kind === 'notes') {
        if (navTo('notes') === false) return;
        if (typeof openNoteDetail === 'function') await openNoteDetail(item.guid);
        return;
      }
      if (kind === 'docs') {
        if (state.docs && Array.isArray(state.docs.documents) && !state.docs.documents.some((d) => d.guid === item.guid)) {
          state.docs.documents.push(item);
        }
        openAppPage('docs');
        if (typeof openCloudDoc === 'function') await openCloudDoc(item.guid);
        return;
      }
      if (kind === 'files') {
        const slot = item.slot || 'phone';
        const targetDir = item.isDir ? (item.path || '/') : (item.dirPath || '/');
        const go = async () => {
          await switchActiveSlot(slot, { skipFmLoad: true });
          syncNav();
          state.fm.type = 'REQUEST_POSTS_FILELIST';
          state.fm.path = targetDir;
          state.fm.lastSignature = '';
          const searchInput = document.getElementById('fmSearchInput');
          if (searchInput) searchInput.value = '';
          const pathInput = document.getElementById('fmPathInput');
          if (pathInput) pathInput.value = targetDir;
          if (typeof fmOpenDir === 'function') {
            fmOpenDir(targetDir);
          } else {
            await loadFmFiles({ silent: false });
          }
          if (!item.isDir && item.name) {
            showToast(`已定位到目录 ${targetDir}：${item.name}`, '', null, 'info', 4000);
          }
        };
        if (navTo('files', { onProceed: go }) === false) return;
        await go();
        return;
      }
      if (kind === 'calendar') {
        openAppPage('calendar');
        const ymd = _gsFormatDateShort(item.startTime);
        if (ymd && typeof selectCalDay === 'function') selectCalDay(ymd);
        if (state.calendar && Array.isArray(state.calendar.events) && state.calendar.events.some((e) => String(e.guid) === String(item.guid))) {
          if (typeof openCalEventModal === 'function') openCalEventModal(item.guid);
        }
        return;
      }
      if (kind === 'recorder') {
        openAppPage('recorder');
        const list = (state.recorder && Array.isArray(state.recorder.filtered) && state.recorder.filtered.length)
          ? state.recorder.filtered
          : ((state.recorder && Array.isArray(state.recorder.items)) ? state.recorder.items : []);
        const recIdx = list.findIndex((x) => (item.filePath && x.filePath === item.filePath) || (item.fileName && x.fileName === item.fileName) || (item.title && x.title === item.title));
        if (recIdx >= 0 && typeof playRecording === 'function') {
          playRecording(recIdx);
        } else {
          showToast(`已打开录音机，请同步后查看「${item.title}」`);
        }
        return;
      }
      if (kind === 'album') {
        openAppPage('album');
        if (typeof openAlbumFolder === 'function') openAlbumFolder(item.folderKey || 'all');
        const filtered = (state.album && Array.isArray(state.album.filtered)) ? state.album.filtered : [];
        const fIdx = filtered.findIndex((x) => (item.path && (x.path === item.path || x.filePath === item.path)) || x.name === item.name);
        if (fIdx >= 0 && typeof openAlbumLightbox === 'function') {
          openAlbumLightbox(fIdx);
        }
      }
    }

    function initGlobalSearch() {
      const input = document.getElementById('globalSearchInput');
      if (!input || input._gsBound) return;
      input._gsBound = true;
      input.addEventListener('focus', () => {
        openGlobalSearch();
      });
      input.addEventListener('input', () => {
        if (!globalSearchState.open) openGlobalSearch();
        runGlobalSearch(input.value);
      });
      input.addEventListener('keydown', (ev) => {
        if (!globalSearchState.open && (ev.key === 'ArrowDown' || ev.key === 'Enter')) {
          openGlobalSearch();
        }
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          const n = globalSearchState.flatItems.length;
          if (n > 0) {
            globalSearchState.activeIndex = (globalSearchState.activeIndex + 1) % n;
            renderGlobalSearchPanel();
            const act = document.querySelector(`#globalSearchResults .gs-item[data-gs-idx="${globalSearchState.activeIndex}"]`);
            if (act && typeof act.scrollIntoView === 'function') act.scrollIntoView({ block: 'nearest' });
          }
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          const n = globalSearchState.flatItems.length;
          if (n > 0) {
            globalSearchState.activeIndex = (globalSearchState.activeIndex - 1 + n) % n;
            renderGlobalSearchPanel();
            const act = document.querySelector(`#globalSearchResults .gs-item[data-gs-idx="${globalSearchState.activeIndex}"]`);
            if (act && typeof act.scrollIntoView === 'function') act.scrollIntoView({ block: 'nearest' });
          }
        } else if (ev.key === 'Enter') {
          ev.preventDefault();
          if (globalSearchState.slashMode) {
            const rawVal = String(input.value || '');
            if (typeof parseDeviceSlashCommand === 'function' && parseDeviceSlashCommand(rawVal)) {
              closeGlobalSearch();
              input.value = '';
              input.blur();
              globalSearchState.query = '';
              globalSearchState.slashMode = false;
              executeSlashCommand(rawVal);
              return;
            }
            const norm = rawVal.trim().toLowerCase().replace(/\s+/g, ' ');
            const exactIdx = globalSearchState.flatItems.findIndex((it) => it && it.kind === 'commands' && it.item && it.item.cmd === norm);
            if (exactIdx >= 0) {
              activateGlobalSearchItem(exactIdx);
              return;
            }
          }
          if (globalSearchState.flatItems.length > 0) {
            activateGlobalSearchItem(globalSearchState.activeIndex);
          }
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          closeGlobalSearch();
          input.blur();
        }
      });
      input.addEventListener('blur', () => {
        const wrap = document.getElementById('globalSearchWrap');
        if (wrap && !globalSearchState.open) wrap.classList.remove('search-focused');
        if (typeof syncMusicPillMarquee === 'function') {
          setTimeout(() => syncMusicPillMarquee(true), 240);
        }
      });
      document.addEventListener('keydown', (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && String(ev.key || '').toLowerCase() === 'k') {
          ev.preventDefault();
          input.focus();
          if (typeof input.select === 'function') input.select();
          openGlobalSearch();
        } else if (ev.key === 'Escape' && musicIslandUi.open) {
          ev.preventDefault();
          closeMusicIsland();
        } else if (ev.key === 'Escape' && currentPage === 'settings' && activeSettingsCategory) {
          const anyModal = document.querySelector('.modal-back.open');
          if (!anyModal && !(globalSearchState && globalSearchState.open)) {
            ev.preventDefault();
            closeSettingsCategory();
          }
        }
      });
    }

    /* ===== Apple Dynamic Island (ADB Music / AppFunctions) ===== */
    const MUSIC_VINYL_FALLBACK_DATA_URI =
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">' +
        '<defs><linearGradient id="v" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#334155"/><stop offset="100%" stop-color="#0f172a"/></linearGradient></defs>' +
        '<rect width="128" height="128" rx="22" fill="url(#v)"/>' +
        '<circle cx="64" cy="64" r="42" fill="#111827" stroke="rgba(255,255,255,0.16)" stroke-width="2"/>' +
        '<circle cx="64" cy="64" r="28" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>' +
        '<circle cx="64" cy="64" r="14" fill="#3b82f6"/>' +
        '<circle cx="64" cy="64" r="4" fill="#0f172a"/></svg>'
      );
    const MI_SVG_PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
    const MI_SVG_PAUSE = '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';
    const MI_SVG_HEART_FILLED = '<svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';
    const MI_SVG_HEART_OUTLINE = '<svg viewBox="0 0 24 24"><path d="M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55l-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z"/></svg>';
    const MI_SVG_LOOP_ALL = '<svg viewBox="0 0 24 24"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>';
    const MI_SVG_LOOP_ONE = '<svg viewBox="0 0 24 24"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zm-4-2V9h-1l-2 1v1h1.5v4H13z"/></svg>';
    const MI_SVG_SHUFFLE = '<svg viewBox="0 0 24 24"><path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/></svg>';

    const musicIslandUi = {
      open: false,
      expandedLyrics: false,
      deviceMenuOpen: false,
      dragging: false,
      dragMs: 0,
      lastTrackKey: '',
      lastLyricsSig: '',
      lastMarqueeSig: '',
      lastPillMarqueeSig: '',
      lastPillLyricText: '',
      activeLyricIdx: -1,
      userScrollUntil: 0,
      basePosMs: 0,
      baseTs: 0,
      ticker: null,
      bound: false,
    };

    function formatMusicTime(ms) {
      const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
      const m = Math.floor(s / 60);
      const r = s % 60;
      return `${m}:${String(r).padStart(2, '0')}`;
    }

    function getInterpolatedMusicPosMs() {
      const m = state.music;
      if (!m || !m.hasTrack) return 0;
      if (musicIslandUi.dragging) return musicIslandUi.dragMs;
      const dur = Number(m.durationMs) || 0;
      let pos = musicIslandUi.basePosMs;
      if (m.isPlaying && musicIslandUi.baseTs > 0) {
        pos += Math.max(0, Date.now() - musicIslandUi.baseTs);
      }
      if (dur > 0 && pos > dur) pos = dur;
      return Math.max(0, Math.round(pos));
    }

    function findActiveLyricIndex(lyrics, posMs) {
      if (!Array.isArray(lyrics) || !lyrics.length) return -1;
      let idx = -1;
      for (let i = 0; i < lyrics.length; i += 1) {
        if (posMs + 120 >= (Number(lyrics[i].timeMs) || 0)) idx = i;
        else break;
      }
      return idx;
    }

    function syncMusicTitleMarquee(force = false) {
      const box = document.getElementById('miTitle');
      const textEl = document.getElementById('miTitleText');
      if (!box || !textEl) return;
      const boxW = box.clientWidth || 0;
      const txt = String(textEl.textContent || '');
      const sig = `${txt}|${boxW}`;
      if (!force && musicIslandUi.lastMarqueeSig === sig) return;
      musicIslandUi.lastMarqueeSig = sig;
      box.classList.remove('is-marquee');
      textEl.classList.remove('is-marquee');
      textEl.style.removeProperty('--mi-marquee-dist');
      textEl.style.removeProperty('--mi-marquee-dur');
      if (typeof document !== 'undefined' && document.documentElement && document.documentElement.getAttribute('data-reduce-motion') === '1') {
        return;
      }
      const textW = textEl.scrollWidth || 0;
      const overflow = textW - boxW;
      if (boxW > 0 && overflow > 6) {
        const dist = overflow + 14;
        const dur = Math.max(9, Math.min(20, 6.5 + dist / 18));
        textEl.style.setProperty('--mi-marquee-dist', `${dist}px`);
        textEl.style.setProperty('--mi-marquee-dur', `${dur.toFixed(1)}s`);
        void textEl.offsetWidth;
        box.classList.add('is-marquee');
        textEl.classList.add('is-marquee');
      }
    }

    function syncMusicPillMarquee(force = false) {
      const box = document.getElementById('miPillText');
      const inner = document.getElementById('miPillTextInner');
      if (!box || !inner) return;
      const boxW = box.clientWidth || 0;
      const txt = String(inner.textContent || '');
      const sig = `${txt}|${boxW}`;
      if (!force && musicIslandUi.lastPillMarqueeSig === sig) return;
      musicIslandUi.lastPillMarqueeSig = sig;
      box.classList.remove('is-marquee');
      inner.classList.remove('is-marquee');
      inner.style.removeProperty('--mi-pill-marquee-dist');
      inner.style.removeProperty('--mi-pill-marquee-dur');
      if (typeof isMotionReduced === 'function' && isMotionReduced()) return;
      const textW = inner.scrollWidth || 0;
      const overflow = textW - boxW;
      if (boxW > 0 && overflow > 4) {
        const dist = overflow + 10;
        const dur = Math.max(4.5, Math.min(14, 2.2 + dist / 32));
        inner.style.setProperty('--mi-pill-marquee-dist', `${dist}px`);
        inner.style.setProperty('--mi-pill-marquee-dur', `${dur.toFixed(1)}s`);
        void inner.offsetWidth;
        box.classList.add('is-marquee');
        inner.classList.add('is-marquee');
      }
    }

    function positionMusicLyrics(activeIdx, { instant = false } = {}) {
      const wrap = document.getElementById('miLyricsWrap');
      const list = document.getElementById('miLyricsList');
      const panel = document.getElementById('musicIslandPanel');
      if (!wrap || !list) return;
      if (panel && panel.scrollTop !== 0) panel.scrollTop = 0;

      const idx = activeIdx >= 0 ? activeIdx : 0;
      const actEl = list.querySelector(`[data-mi-lidx="${idx}"]`);
      if (!actEl) return;

      if (musicIslandUi.expandedLyrics) {
        list.style.transform = '';
        if (!instant && Date.now() < musicIslandUi.userScrollUntil) return;
        const targetTop = Math.max(0, actEl.offsetTop - Math.round((wrap.clientHeight - actEl.offsetHeight) / 2));
        if (typeof wrap.scrollTo === 'function') {
          wrap.scrollTo({ top: targetTop, behavior: instant ? 'auto' : 'smooth' });
        } else {
          wrap.scrollTop = targetTop;
        }
      } else {
        if (wrap.scrollTop !== 0) wrap.scrollTop = 0;
        const offset = Math.round((wrap.clientHeight - actEl.offsetHeight) / 2 - actEl.offsetTop);
        if (instant) {
          const prevTr = list.style.transition;
          list.style.transition = 'none';
          list.style.transform = `translateY(${offset}px)`;
          void list.offsetHeight;
          list.style.transition = prevTr || '';
        } else {
          list.style.transform = `translateY(${offset}px)`;
        }
      }
    }

    function renderMusicLyrics(posMs, { instant = false } = {}) {
      const wrap = document.getElementById('miLyricsWrap');
      const list = document.getElementById('miLyricsList');
      const toggleBtn = document.getElementById('miLyricsToggleBtn');
      const panel = document.getElementById('musicIslandPanel');
      const m = state.music;
      if (!wrap || !list || !m) return;
      if (panel && panel.scrollTop !== 0) panel.scrollTop = 0;

      const lines = Array.isArray(m.lyrics) ? m.lyrics : [];
      if (!lines.length) {
        wrap.style.display = 'none';
        list.innerHTML = '';
        list.style.transform = '';
        wrap.classList.remove('expanded');
        if (toggleBtn) toggleBtn.style.display = 'none';
        musicIslandUi.expandedLyrics = false;
        musicIslandUi.lastLyricsSig = '';
        musicIslandUi.activeLyricIdx = -1;
        if (typeof syncMusicStageLyrics === 'function') syncMusicStageLyrics(posMs);
        return;
      }

      wrap.style.display = '';
      if (toggleBtn) toggleBtn.style.display = '';
      wrap.classList.toggle('expanded', Boolean(musicIslandUi.expandedLyrics));

      const canSeek = Boolean(m.capabilities && m.capabilities.seek);
      const hasWord = isEffectiveWordLyricsActive(m);
      const sig = `${m.trackKey || ''}|${lines.length}|${canSeek ? 1 : 0}|${hasWord ? 1 : 0}`;
      let rebuilt = false;
      if (musicIslandUi.lastLyricsSig !== sig) {
        musicIslandUi.lastLyricsSig = sig;
        let html = '';
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          const trans = line.translation ? `<span class="mi-lyric-trans">${escapeHtml(line.translation)}</span>` : '';
          const clickAttr = canSeek && !line.untimed ? ` onclick="seekMusicToMs(${Number(line.timeMs) || 0})"` : '';
          const innerHtml = buildKaraokeWordsHtml(hasWord ? line.words : null, line.text || '');
          html += `<div class="mi-lyric-line" data-mi-lidx="${i}"${clickAttr}>${innerHtml}${trans}</div>`;
        }
        list.innerHTML = html;
        rebuilt = true;
      }

      const lyricPosMs = getLyricSyncedPosMs(posMs);
      const activeIdx = findActiveLyricIndex(lines, lyricPosMs);
      const changed = rebuilt || activeIdx !== musicIslandUi.activeLyricIdx;
      musicIslandUi.activeLyricIdx = activeIdx;
      if (changed) {
        const nodes = list.querySelectorAll('.mi-lyric-line');
        const pivot = activeIdx >= 0 ? activeIdx : 0;
        for (let i = 0; i < nodes.length; i += 1) {
          nodes[i].classList.toggle('active', i === activeIdx);
          nodes[i].classList.toggle('near', i !== activeIdx && Math.abs(i - pivot) === 1);
        }
      }
      positionMusicLyrics(activeIdx, { instant: instant || rebuilt });
      if (musicIslandUi.open && typeof syncMusicStageLyrics === 'function') {
        syncMusicStageLyrics(posMs);
      }
      updateKaraokeWordSweep(lyricPosMs);
    }

    function buildKaraokeWordsHtml(words, fallbackText) {
      if (!Array.isArray(words) || !words.length) {
        return escapeHtml(fallbackText || '');
      }
      let out = '';
      for (let i = 0; i < words.length; i += 1) {
        const w = words[i];
        if (!w) continue;
        const wt = Math.max(0, Math.round(Number(w.timeMs) || 0));
        const wd = Math.max(0, Math.round(Number(w.durationMs) || 0));
        out += `<span class="mi-kword" data-wt="${wt}" data-wd="${wd}">${escapeHtml(w.text || '')}</span>`;
      }
      return out || escapeHtml(fallbackText || '');
    }

    function fillKaraokeMainSpan(spanEl, item) {
      if (!spanEl) return;
      const words = item && Array.isArray(item.words) ? item.words : null;
      if (!words || !words.length) {
        spanEl.textContent = (item && item.text) || '';
        return;
      }
      spanEl.textContent = '';
      for (let i = 0; i < words.length; i += 1) {
        const w = words[i];
        if (!w) continue;
        const s = document.createElement('span');
        s.className = 'mi-kword';
        s.setAttribute('data-wt', String(Math.max(0, Math.round(Number(w.timeMs) || 0))));
        s.setAttribute('data-wd', String(Math.max(0, Math.round(Number(w.durationMs) || 0))));
        s.textContent = w.text || '';
        spanEl.appendChild(s);
      }
    }

    const karaokeUi = {
      raf: 0,
    };

    function isMusicWordLyricsEnabled() {
      if (state.appPrefs && state.appPrefs.musicWordLyricsEnabled !== undefined) {
        return state.appPrefs.musicWordLyricsEnabled !== false;
      }
      try {
        return localStorage.getItem('vivo_mi_word_lyrics') !== '0';
      } catch (_) {
        return true;
      }
    }

    function isEffectiveWordLyricsActive(m) {
      return Boolean(isMusicWordLyricsEnabled() && m && m.hasWordLyrics);
    }

    function _applySweepToContainer(containerEl, lyricPosMs, reduced) {
      if (!containerEl || typeof containerEl.querySelectorAll !== 'function') return;
      const spans = containerEl.querySelectorAll('.mi-kword');
      if (!spans.length) return;
      for (let i = 0; i < spans.length; i += 1) {
        const sp = spans[i];
        const wt = Number(sp.getAttribute('data-wt')) || 0;
        const wd = Math.max(1, Number(sp.getAttribute('data-wd')) || 1);
        let p = 0;
        let singing = false;
        let sung = false;
        if (lyricPosMs >= wt + wd) {
          p = 100;
          sung = true;
        } else if (lyricPosMs >= wt) {
          p = reduced ? 100 : Math.min(100, Math.max(0, ((lyricPosMs - wt) / wd) * 100));
          singing = !reduced;
          sung = reduced;
        }
        const pctStr = `${p.toFixed(1)}%`;
        if (sp.style.getPropertyValue('--kw-p') !== pctStr) {
          sp.style.setProperty('--kw-p', pctStr);
        }
        sp.classList.toggle('is-singing', singing);
        sp.classList.toggle('is-sung', sung);
      }
    }

    function updateKaraokeWordSweep(forcedLyricPosMs) {
      const m = state.music;
      if (!isEffectiveWordLyricsActive(m)) return;
      const reduced = typeof isMotionReduced === 'function' && isMotionReduced();
      const lyricPosMs = Number.isFinite(forcedLyricPosMs)
        ? forcedLyricPosMs
        : getLyricSyncedPosMs(getInterpolatedMusicPosMs());

      const listEl = document.getElementById('miLyricsList');
      if (listEl) {
        const activeLine = listEl.querySelector('.mi-lyric-line.active');
        if (activeLine) _applySweepToContainer(activeLine, lyricPosMs, reduced);
      }
      const stageEl = document.getElementById('musicStageLyrics');
      if (stageEl) {
        const curLines = stageEl.querySelectorAll('.mi-stage-line.is-current:not(.is-leaving)');
        for (let i = 0; i < curLines.length; i += 1) {
          _applySweepToContainer(curLines[i], lyricPosMs, reduced);
        }
      }
      updateInterludeDots(lyricPosMs);
    }

    function buildDisplayLinesWithInterludes(rawLines) {
      const src = Array.isArray(rawLines) ? rawLines : [];
      if (!src.length) return [];
      if (buildDisplayLinesWithInterludes._cacheRef === src && buildDisplayLinesWithInterludes._cacheVal) {
        return buildDisplayLinesWithInterludes._cacheVal;
      }
      const nonEmpty = [];
      for (let i = 0; i < src.length; i += 1) {
        const l = src[i];
        if (!l || l.untimed) continue;
        if (String(l.text || '').trim()) nonEmpty.push(l);
      }
      if (!nonEmpty.length) {
        return src.map((l, idx) => ({
          ...l,
          origIdx: idx,
          isInterlude: false,
        }));
      }
      if (nonEmpty.length === 1 && /纯音乐/.test(String(nonEmpty[0].text || ''))) {
        return [{
          ...nonEmpty[0],
          origIdx: 0,
          isInterlude: false,
        }];
      }

      const out = [];
      let prevWasInterlude = false;
      const firstVocal = nonEmpty[0];
      if ((Number(firstVocal.timeMs) || 0) > 5000) {
        out.push({
          timeMs: 500,
          durationMs: Math.max(3000, Math.round(Number(firstVocal.timeMs) - 500)),
          text: '',
          isInterlude: true,
          origIdx: -1,
        });
        prevWasInterlude = true;
      }

      const timed = [];
      for (let i = 0; i < src.length; i += 1) {
        const l = src[i];
        if (!l || l.untimed) continue;
        timed.push({ l, origIdx: i, timeMs: Number(l.timeMs) || 0, text: String(l.text || '').trim() });
      }

      for (let i = 0; i < timed.length; i += 1) {
        const cur = timed[i];
        if (!cur.text) {
          const next = timed[i + 1];
          if (next && (next.timeMs - cur.timeMs) > 5000 && !prevWasInterlude && out.length > 0) {
            out.push({
              timeMs: cur.timeMs,
              durationMs: Math.round(next.timeMs - cur.timeMs),
              text: '',
              isInterlude: true,
              origIdx: cur.origIdx,
            });
            prevWasInterlude = true;
          }
          continue;
        }
        out.push({
          ...cur.l,
          text: String(cur.l.text || '').trim(),
          translation: String(cur.l.translation || '').trim(),
          timeMs: cur.timeMs,
          origIdx: cur.origIdx,
          isInterlude: false,
        });
        prevWasInterlude = false;

        // Check gap to next vocal line for auto-inserted interlude
        let nextVocal = null;
        for (let j = i + 1; j < timed.length; j += 1) {
          if (timed[j].text) {
            nextVocal = timed[j];
            break;
          }
          // If an explicit blank line directly follows with >5s gap, let the next iteration handle it
          if (timed[j + 1] && (timed[j + 1].timeMs - timed[j].timeMs) > 5000) {
            nextVocal = null;
            break;
          }
        }
        if (nextVocal && !prevWasInterlude) {
          const hasExplicitDur = cur.l.durationMs !== undefined && Number.isFinite(Number(cur.l.durationMs));
          if (hasExplicitDur) {
            const lineEnd = cur.timeMs + Math.max(0, Number(cur.l.durationMs) || 0);
            const gap = nextVocal.timeMs - lineEnd;
            const interDur = Math.round(gap - 600);
            if (gap >= 5000 && interDur >= 3000) {
              out.push({
                timeMs: Math.round(lineEnd + 300),
                durationMs: interDur,
                text: '',
                isInterlude: true,
                origIdx: cur.origIdx,
              });
              prevWasInterlude = true;
            }
          } else {
            const gap = nextVocal.timeMs - cur.timeMs;
            const interDur = Math.round(gap - 4800);
            if (gap >= 10000 && interDur >= 3000) {
              out.push({
                timeMs: Math.round(cur.timeMs + 4500),
                durationMs: interDur,
                text: '',
                isInterlude: true,
                origIdx: cur.origIdx,
              });
              prevWasInterlude = true;
            }
          }
        }
      }
      buildDisplayLinesWithInterludes._cacheRef = src;
      buildDisplayLinesWithInterludes._cacheVal = out;
      return out;
    }

    function _buildInterludeDotsHtml(item) {
      const startMs = Math.max(0, Math.round(Number(item && item.timeMs) || 0));
      const durMs = Math.max(1500, Math.round(Number(item && item.durationMs) || 4500));
      const perDot = Math.round(durMs / 3);
      let dots = '';
      for (let i = 0; i < 3; i += 1) {
        dots += `<span class="mi-interlude-dot" data-it="${startMs + perDot * i}" data-id="${perDot}"></span>`;
      }
      return `<span class="mi-interlude-inner" aria-hidden="true">${dots}</span>`;
    }

    function isActiveInterludeVisible(m) {
      if (!musicIslandUi.open || !m || !m.hasTrack) return false;
      const stage1 = typeof document !== 'undefined' ? document.querySelector('#musicStageLyrics .mi-stage-line.is-current.is-interlude:not(.is-leaving)') : null;
      if (stage1) return true;
      const stage2 = typeof document !== 'undefined' ? document.querySelector('#musicRnpStage.open .mi-rnp-line.is-current.is-interlude') : null;
      return Boolean(stage2);
    }

    function updateInterludeDots(forcedLyricPosMs) {
      if (typeof document === 'undefined') return;
      const containers = document.querySelectorAll(
        '#musicStageLyrics .mi-stage-line.is-current.is-interlude:not(.is-leaving), #musicRnpStage.open .mi-rnp-line.is-current.is-interlude'
      );
      if (!containers.length) return;
      const reduced = typeof isMotionReduced === 'function' && isMotionReduced();
      const lyricPosMs = Number.isFinite(forcedLyricPosMs)
        ? forcedLyricPosMs
        : getLyricSyncedPosMs(getInterpolatedMusicPosMs());
      for (let c = 0; c < containers.length; c += 1) {
        const dots = containers[c].querySelectorAll('.mi-interlude-dot');
        for (let i = 0; i < dots.length; i += 1) {
          const dot = dots[i];
          const dt = Number(dot.getAttribute('data-it')) || 0;
          const dd = Math.max(1, Number(dot.getAttribute('data-id')) || 1000);
          let ratio = 0;
          if (lyricPosMs >= dt + dd) ratio = 1;
          else if (lyricPosMs >= dt) ratio = reduced ? 1 : Math.min(1, Math.max(0, (lyricPosMs - dt) / dd));
          const op = (0.24 + 0.72 * ratio).toFixed(3);
          const sc = (0.86 + 0.16 * ratio).toFixed(3);
          const floatY = reduced ? 0 : (-Math.sin(ratio * Math.PI) * 3.5);
          dot.style.opacity = op;
          dot.style.transform = `translateY(${floatY.toFixed(2)}px) scale(${sc})`;
          dot.classList.toggle('is-lit', ratio >= 0.12);
        }
      }
    }

    function _karaokeRafTick() {
      karaokeUi.raf = 0;
      const m = state.music;
      const isHidden = typeof document !== 'undefined' && Boolean(document.hidden);
      const isStyle2 = getMusicLyricsStyle() === 'style2';
      const wantWord = isStyle2
        ? Boolean(getMusicRnpConfig().karaokeAnim !== 'off' && m && m.hasWordLyrics)
        : isEffectiveWordLyricsActive(m);
      const wantInterlude = isActiveInterludeVisible(m);
      if (!musicIslandUi.open || !m || !m.hasTrack || !m.isPlaying || (!wantWord && !wantInterlude) || isHidden) {
        return;
      }
      if (wantWord) {
        if (isStyle2) updateRnpKaraokeSweep();
        else updateKaraokeWordSweep();
      }
      if (wantInterlude) updateInterludeDots();
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
      karaokeUi.raf = raf(_karaokeRafTick);
    }

    function syncKaraokeRaf() {
      const m = state.music;
      const isHidden = typeof document !== 'undefined' && Boolean(document.hidden);
      const isStyle2 = getMusicLyricsStyle() === 'style2';
      const wantWord = isStyle2
        ? Boolean(getMusicRnpConfig().karaokeAnim !== 'off' && m && m.hasWordLyrics)
        : isEffectiveWordLyricsActive(m);
      const wantInterlude = isActiveInterludeVisible(m);
      const want = Boolean(musicIslandUi.open && m && m.hasTrack && m.isPlaying && (wantWord || wantInterlude) && !isHidden);
      if (want && !karaokeUi.raf) {
        const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
        karaokeUi.raf = raf(_karaokeRafTick);
      } else if (!want && karaokeUi.raf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(karaokeUi.raf);
        else clearTimeout(karaokeUi.raf);
        karaokeUi.raf = 0;
      }
    }

    const STAGE_CUR_MAX_SCALE = 1.04;
    const STAGE_PREV_VANISH_SCALE = 1.075;
    const STAGE_PREV_FADE_OUT_MS = 460;
    const STAGE_PREV_MAX_TOTAL_MS = 3500;
    const STAGE_PREV_MAX_FADE_START_MS = STAGE_PREV_MAX_TOTAL_MS - STAGE_PREV_FADE_OUT_MS;
    const musicStageUi = {
      tlKey: '',
      brKey: '',
      tlDismissedKey: '',
      brDismissedKey: '',
      tlPrevMeta: null,
      brPrevMeta: null,
      clearTimer: null,
    };

    function calcPrevFadeStartMs(nextLineDurMs) {
      const adaptive = Math.round(Math.max(1200, Math.min(2200, (Number(nextLineDurMs) || 3200) * 0.55)));
      return Math.min(STAGE_PREV_MAX_FADE_START_MS, adaptive);
    }

    function readElementVisualScale(el) {
      if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return 1;
      const tf = window.getComputedStyle(el).transform;
      if (!tf || tf === 'none') return 1;
      const m = tf.match(/^matrix\(([^)]+)\)$/);
      if (!m) return 1;
      const parts = m[1].split(',').map((v) => parseFloat(v.trim()));
      if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return 1;
      return Math.hypot(parts[0], parts[1]);
    }

    function checkPreviousStageLyricAutoFade(lyricPosMs) {
      if (!musicIslandUi.open || !isMusicStageLyricsEnabled()) return;
      if (typeof isMotionReduced === 'function' && isMotionReduced()) return;
      const now = Date.now();
      const slots = [
        ['miStageSlotTL', 'tlKey', 'tlDismissedKey', 'tlPrevMeta'],
        ['miStageSlotBR', 'brKey', 'brDismissedKey', 'brPrevMeta'],
      ];
      const playing = Boolean(state.music && state.music.isPlaying);
      for (const [id, sideKey, dismissKey, prevMetaKey] of slots) {
        const meta = musicStageUi[prevMetaKey];
        if (!playing) {
          if (meta) meta.lastTickTs = now;
          continue;
        }
        const slot = document.getElementById(id);
        if (!slot) continue;
        const curScaleEl = slot.querySelector('.mi-stage-line.is-current:not(.is-leaving) .mi-stage-scale:not(.is-scale-capped)');
        if (curScaleEl && readElementVisualScale(curScaleEl) >= STAGE_CUR_MAX_SCALE) {
          curScaleEl.classList.add('is-scale-capped');
        }
        const prevEl = slot.querySelector('.mi-stage-line.is-previous:not(.is-leaving)');
        if (!prevEl) continue;
        const scaleEl = prevEl.querySelector('.mi-stage-scale');
        let shouldFade = readElementVisualScale(scaleEl) >= STAGE_PREV_VANISH_SCALE;
        if (meta && meta.key === musicStageUi[sideKey]) {
          meta.elapsedMs += Math.min(250, Math.max(0, now - (meta.lastTickTs || now)));
          meta.lastTickTs = now;
          const clockElapsed = (Number.isFinite(meta.endedAtPosMs) && Number.isFinite(lyricPosMs))
            ? Math.max(0, lyricPosMs - meta.endedAtPosMs)
            : 0;
          const effectiveElapsed = Math.max(meta.elapsedMs, clockElapsed);
          if (effectiveElapsed >= meta.fadeStartMs || effectiveElapsed >= STAGE_PREV_MAX_FADE_START_MS) {
            shouldFade = true;
          }
        }
        if (shouldFade) {
          musicStageUi[dismissKey] = musicStageUi[sideKey];
          musicStageUi[prevMetaKey] = null;
          fadeOutStageSlot(slot);
        }
      }
    }

    function isMusicStageLyricsEnabled() {
      if (state.appPrefs && state.appPrefs.musicStageLyricsEnabled !== undefined) {
        return state.appPrefs.musicStageLyricsEnabled !== false;
      }
      try {
        return localStorage.getItem('vivo_mi_stage_lyrics') !== '0';
      } catch (_) {
        return true;
      }
    }

    function fitStageLinesNowrap() {
      const stage = document.getElementById('musicStageLyrics');
      if (!stage) return;
      const lines = stage.querySelectorAll('.mi-stage-line:not(.is-leaving)');
      if (!stage.classList.contains('is-nowrap')) {
        for (const el of lines) {
          el.style.removeProperty('--mi-stage-line-fit');
        }
        return;
      }
      const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
      const sidePad = parseFloat(stage.style.getPropertyValue('--mi-stage-side')) || 80;
      const availW = Math.max(160, ((stage.clientWidth || (vw - sidePad * 2)) / 1.15));
      for (const el of lines) {
        el.style.setProperty('--mi-stage-line-fit', '1');
        const main = el.querySelector('.mi-stage-main');
        if (!main) continue;
        const needed = main.scrollWidth || 0;
        if (needed > availW) {
          const ratio = Math.max(0.42, availW / needed);
          el.style.setProperty('--mi-stage-line-fit', ratio.toFixed(3));
        }
      }
    }

    function syncMusicStageLayout() {
      const stage = document.getElementById('musicStageLyrics');
      if (!stage) return;
      const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
      const vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
      const panel = document.getElementById('musicIslandPanel');
      const panelScale = Math.max(0.8, Math.min(1.35, Number((state.appPrefs && state.appPrefs.musicPanelScale) || 100) / 100));
      const panelBottom = (panel && panel.offsetHeight > 0)
        ? (panel.offsetTop + panel.offsetHeight)
        : Math.round(44 + 280 * panelScale);
      const topGap = Math.max(18, Math.min(44, Math.round(vh * 0.032)));
      const stageTop = Math.round(panelBottom + topGap);
      const bottomPad = Math.max(22, Math.min(54, Math.round(vh * 0.045)));
      const stageHeight = vh - stageTop - bottomPad;
      let rawInset = 0;
      if (state.appPrefs && state.appPrefs.musicStageLyricsInset !== undefined) {
        rawInset = Number(state.appPrefs.musicStageLyricsInset);
      } else {
        try { rawInset = Number(localStorage.getItem('vivo_mi_stage_lyrics_inset') || 0); } catch (_) {}
      }
      const insetRatio = Math.max(0, Math.min(1, (Number.isFinite(rawInset) ? rawInset : 0) / 100));
      const baseSide = Math.max(28, Math.min(110, Math.round(vw * 0.085)));
      const maxSide = Math.max(baseSide, Math.min(Math.round(vw * 0.28), Math.floor((vw - Math.min(vw - 48, 360)) / 2)));
      const sidePad = Math.round(baseSide + (maxSide - baseSide) * insetRatio);
      if (stageHeight < 92 || vw < 520) {
        stage.classList.add('is-cramped');
        return;
      }
      stage.classList.remove('is-cramped');
      let wrapMode = 'wrap';
      if (state.appPrefs && state.appPrefs.musicStageLyricsWrap) {
        wrapMode = state.appPrefs.musicStageLyricsWrap === 'nowrap' ? 'nowrap' : 'wrap';
      } else {
        try { wrapMode = localStorage.getItem('vivo_mi_stage_lyrics_wrap') === 'nowrap' ? 'nowrap' : 'wrap'; } catch (_) {}
      }
      stage.classList.toggle('is-nowrap', wrapMode === 'nowrap');
      const fit = Math.min(stageHeight * 0.1235, vw * 0.0325);
      const scaleBlend = 0.72 + 0.28 * panelScale;
      let rawStageScale = 100;
      if (state.appPrefs && state.appPrefs.musicStageLyricsScale !== undefined) {
        rawStageScale = Number(state.appPrefs.musicStageLyricsScale);
      } else {
        try { rawStageScale = Number(localStorage.getItem('vivo_mi_stage_lyrics_scale') || 100); } catch (_) {}
      }
      const stageScale = Math.max(0.7, Math.min(1.6, (Number.isFinite(rawStageScale) && rawStageScale > 0 ? rawStageScale : 100) / 100));
      const fs = Math.max(14, Math.min(72, Math.round(fit * scaleBlend * stageScale)));
      let rawVInset = 0;
      if (state.appPrefs && state.appPrefs.musicStageLyricsVInset !== undefined) {
        rawVInset = Number(state.appPrefs.musicStageLyricsVInset);
      } else {
        try { rawVInset = Number(localStorage.getItem('vivo_mi_stage_lyrics_v_inset') || 0); } catch (_) {}
      }
      const vInsetRatio = Math.max(0, Math.min(1, (Number.isFinite(rawVInset) ? rawVInset : 0) / 100));
      const minTwoRowHeight = Math.round(fs * 2.8 + 16);
      const maxVPad = Math.max(0, Math.floor((stageHeight - minTwoRowHeight) / 2));
      const vPad = Math.round(maxVPad * vInsetRatio);
      const baseRowGap = Math.max(8, Math.min(24, Math.round(vh * 0.024)));
      const rowGap = Math.round(baseRowGap - (baseRowGap - 4) * vInsetRatio);
      stage.style.setProperty('--mi-stage-top', `${stageTop}px`);
      stage.style.setProperty('--mi-stage-bottom', `${bottomPad}px`);
      stage.style.setProperty('--mi-stage-side', `${sidePad}px`);
      stage.style.setProperty('--mi-stage-vpad', `${vPad}px`);
      stage.style.setProperty('--mi-stage-row-gap', `${rowGap}px`);
      stage.style.setProperty('--mi-stage-fs', `${fs}px`);
      fitStageLinesNowrap();
    }

    function fadeOutStageSlot(slotEl, { immediate = false } = {}) {
      if (!slotEl) return false;
      if (immediate || (typeof isMotionReduced === 'function' && isMotionReduced())) {
        const had = Boolean(slotEl.childNodes && slotEl.childNodes.length);
        slotEl.innerHTML = '';
        return had;
      }
      const items = slotEl.querySelectorAll('.mi-stage-line:not(.is-leaving)');
      if (!items.length) return false;
      for (const node of items) {
        node.classList.remove('is-entering', 'has-replace-delay');
        node.classList.add('is-leaving');
        setTimeout(() => {
          if (node.parentNode) node.parentNode.removeChild(node);
        }, 500);
      }
      return true;
    }

    function clearMusicStageLyrics({ immediate = false } = {}) {
      if (musicStageUi.clearTimer) {
        clearTimeout(musicStageUi.clearTimer);
        musicStageUi.clearTimer = null;
      }
      musicStageUi.tlKey = '';
      musicStageUi.brKey = '';
      musicStageUi.tlDismissedKey = '';
      musicStageUi.brDismissedKey = '';
      musicStageUi.tlPrevMeta = null;
      musicStageUi.brPrevMeta = null;
      fadeOutStageSlot(document.getElementById('miStageSlotTL'), { immediate });
      fadeOutStageSlot(document.getElementById('miStageSlotBR'), { immediate });
    }

    function setStageSlotLine(slotEl, sideKey, item, { isCurrent, growDurSec, lineDurMs, remainingMs, prevFadeStartMs, prevEndedAtPosMs, lyricPosMs, reduced }) {
      if (!slotEl) return;
      const dismissKey = sideKey === 'tlKey' ? 'tlDismissedKey' : 'brDismissedKey';
      const prevMetaKey = sideKey === 'tlKey' ? 'tlPrevMeta' : 'brPrevMeta';
      if (!item) {
        if (musicStageUi[sideKey]) {
          fadeOutStageSlot(slotEl, { immediate: reduced });
          musicStageUi[sideKey] = '';
        }
        musicStageUi[dismissKey] = '';
        musicStageUi[prevMetaKey] = null;
        return;
      }
      if (isCurrent) {
        musicStageUi[prevMetaKey] = null;
      } else {
        const clockElapsed = (Number.isFinite(prevEndedAtPosMs) && Number.isFinite(lyricPosMs))
          ? Math.max(0, lyricPosMs - prevEndedAtPosMs)
          : 0;
        const clampedFadeStart = Math.min(STAGE_PREV_MAX_FADE_START_MS, Number(prevFadeStartMs) || 2000);
        const existingMeta = musicStageUi[prevMetaKey];
        if (!existingMeta || existingMeta.key !== item.key) {
          musicStageUi[prevMetaKey] = {
            key: item.key,
            elapsedMs: clockElapsed,
            fadeStartMs: clampedFadeStart,
            endedAtPosMs: prevEndedAtPosMs,
            lastTickTs: Date.now(),
          };
        } else {
          existingMeta.fadeStartMs = clampedFadeStart;
          existingMeta.endedAtPosMs = prevEndedAtPosMs;
        }
        if (musicStageUi[sideKey] !== item.key && clockElapsed >= clampedFadeStart) {
          fadeOutStageSlot(slotEl, { immediate: reduced });
          musicStageUi[sideKey] = item.key;
          musicStageUi[dismissKey] = item.key;
          musicStageUi[prevMetaKey] = null;
          return;
        }
      }
      const isKaraoke = Boolean(!item.isInterlude && Array.isArray(item.words) && item.words.length > 0);
      if (musicStageUi[sideKey] === item.key) {
        if (!isCurrent && musicStageUi[dismissKey] === item.key) {
          return;
        }
        const existing = slotEl.querySelector('.mi-stage-line:not(.is-leaving)');
        if (existing) {
          existing.classList.toggle('is-current', Boolean(isCurrent));
          existing.classList.toggle('is-previous', !isCurrent);
          existing.classList.toggle('is-karaoke', isKaraoke);
          existing.classList.toggle('is-interlude', Boolean(item.isInterlude));
          if (!isCurrent) {
            const scaleEl = existing.querySelector('.mi-stage-scale');
            if (scaleEl) scaleEl.classList.remove('is-scale-capped');
          }
          return;
        }
      }
      musicStageUi[dismissKey] = '';
      const hadPrev = fadeOutStageSlot(slotEl, { immediate: reduced });
      const el = document.createElement('div');
      el.className = [
        'mi-stage-line',
        reduced ? '' : 'is-entering',
        (!reduced && hadPrev) ? 'has-replace-delay' : '',
        isCurrent ? 'is-current' : 'is-previous',
        isKaraoke ? 'is-karaoke' : '',
        item.isInterlude ? 'is-interlude' : '',
      ].filter(Boolean).join(' ');
      const scaleWrap = document.createElement('div');
      scaleWrap.className = 'mi-stage-scale';
      scaleWrap.style.setProperty('--mi-stage-grow-dur', `${growDurSec.toFixed(2)}s`);
      const content = document.createElement('div');
      content.className = 'mi-stage-content';
      if (item.isInterlude) {
        content.innerHTML = _buildInterludeDotsHtml(item);
        scaleWrap.appendChild(content);
        el.appendChild(scaleWrap);
        slotEl.appendChild(el);
        musicStageUi[sideKey] = item.key;
        return;
      }
      const mainSpan = document.createElement('span');
      mainSpan.className = 'mi-stage-main';
      fillKaraokeMainSpan(mainSpan, item);
      content.appendChild(mainSpan);
      if (item.trans) {
        const transSpan = document.createElement('span');
        transSpan.className = 'mi-stage-trans';
        transSpan.textContent = item.trans;
        content.appendChild(transSpan);
      }
      const baseMs = Number.isFinite(remainingMs) && remainingMs > 0
        ? Math.min(lineDurMs || remainingMs, remainingMs)
        : (lineDurMs || 3200);
      const rawDelayMs = hadPrev ? 200 : 60;
      const delayMs = Math.min(rawDelayMs, Math.round(baseMs * 0.14));
      const meteorDurMs = Math.max(650, Math.min(7500, Math.round((baseMs - delayMs) * 0.92)));
      const meteor = document.createElement('span');
      meteor.className = 'mi-stage-meteor';
      meteor.setAttribute('aria-hidden', 'true');
      meteor.style.setProperty('--mi-meteor-dur', `${(meteorDurMs / 1000).toFixed(2)}s`);
      meteor.style.setProperty('--mi-meteor-delay', `${(delayMs / 1000).toFixed(2)}s`);
      const meteorTrail = document.createElement('span');
      meteorTrail.className = 'mi-stage-meteor-trail';
      meteorTrail.appendChild(document.createElement('i'));
      const meteorHead = document.createElement('span');
      meteorHead.className = 'mi-stage-meteor-head';
      meteor.appendChild(meteorTrail);
      meteor.appendChild(meteorHead);
      content.appendChild(meteor);
      scaleWrap.appendChild(content);
      el.appendChild(scaleWrap);
      slotEl.appendChild(el);
      musicStageUi[sideKey] = item.key;
      fitStageLinesNowrap();
    }

    function getMusicLyricsStyle() {
      if (state.appPrefs && (state.appPrefs.musicLyricsStyle === 'style2' || state.appPrefs.musicLyricsStyle === 'style1')) {
        return state.appPrefs.musicLyricsStyle;
      }
      try {
        return localStorage.getItem('vivo_mi_lyrics_style') === 'style2' ? 'style2' : 'style1';
      } catch (_) {
        return 'style1';
      }
    }

    function getMusicRnpConfig() {
      const p = state.appPrefs || {};
      const readBool = (prefVal, lsKey, fallback = true) => {
        if (prefVal !== undefined) return Boolean(prefVal);
        try {
          const raw = localStorage.getItem(lsKey);
          if (raw === '0') return false;
          if (raw === '1') return true;
        } catch (_) {}
        return fallback;
      };
      const readNum = (prefVal, lsKey, min, max, fallback) => {
        let raw = prefVal;
        if (raw === undefined || raw === null || !Number.isFinite(Number(raw))) {
          try { raw = localStorage.getItem(lsKey); } catch (_) { raw = null; }
        }
        const n = Number(raw);
        if (!Number.isFinite(n)) return fallback;
        return Math.max(min, Math.min(max, Math.round(n)));
      };
      let karaokeAnim = p.musicRnpKaraokeAnim;
      if (karaokeAnim !== 'off' && karaokeAnim !== 'float' && karaokeAnim !== 'slide') {
        try { karaokeAnim = localStorage.getItem('vivo_mi_rnp_karaoke_anim'); } catch (_) {}
      }
      if (karaokeAnim !== 'off' && karaokeAnim !== 'float' && karaokeAnim !== 'slide') karaokeAnim = 'float';
      return {
        zoom: readBool(p.musicRnpZoom, 'vivo_mi_rnp_zoom', true),
        rotate: readBool(p.musicRnpRotate, 'vivo_mi_rnp_rotate', true),
        curvature: readNum(p.musicRnpCurvature, 'vivo_mi_rnp_curvature', 10, 80, 30),
        karaokeAnim,
        stagger: readBool(p.musicRnpStagger, 'vivo_mi_rnp_stagger', true),
        fontSize: readNum(p.musicRnpFontSize, 'vivo_mi_rnp_font_size', 16, 84, 51),
        gap: readNum(p.musicRnpGap, 'vivo_mi_rnp_gap', 0, 360, 208),
      };
    }

    function computeMusicRnpTransforms({
      heights,
      interludeFlags,
      focusIdx,
      containerHeight,
      viewportHeight,
      fontSize,
      zoom,
      rotate,
      curvature,
      stagger,
      prevFocusIdx,
      scrollingMode,
    }) {
      const list = Array.isArray(heights) ? heights : [];
      const flags = Array.isArray(interludeFlags) ? interludeFlags : [];
      const count = list.length;
      if (!count) return [];
      const fs = Math.max(16, Math.min(84, Number(fontSize) || 51));
      const ch = Math.max(100, Number(containerHeight) || 560);
      const vh = Math.max(200, Number(viewportHeight) || ch);
      const curv = Math.max(10, Math.min(80, Number(curvature) || 30));
      const current = Math.min(Math.max(Number(focusIdx) || 0, 0), count - 1);
      const prevFocus = Number.isFinite(Number(prevFocusIdx)) ? Number(prevFocusIdx) : current;
      const space = fs * 1.2;

      const delayByOffset = (offset) => {
        if (current === prevFocus || scrollingMode || !stagger) return 0;
        const sign = current - prevFocus > 0 ? 1 : -1;
        const clamped = Math.max(-4, Math.min(4, offset)) * sign + 4;
        return clamped * 50;
      };
      const scaleByOffset = (offset) => {
        if (!zoom) return 1;
        const a = Math.max(1 - Math.abs(offset) * 0.2, 0);
        return a * a * a * 0.3 + 0.7;
      };
      const setRotateTransform = (line, yOffset, height) => {
        if (!rotate) {
          line.hidden = Math.abs(yOffset) > vh * 1.2;
          return;
        }
        const originX = -120 + (curv - 25);
        const originY = -(yOffset + height / 2);
        const len = Math.sqrt(originX * originX + originY * originY);
        const rawRot = (yOffset / vh) * -curv;
        line.rotate = Math.max(-90, Math.min(90, rawRot));
        const deg = line.rotate + (Math.atan2(originY, originX) * 180) / Math.PI;
        const rad = (deg * Math.PI) / 180;
        line.extraTop = Math.sin(rad) * len - originY;
        line.left = Math.cos(rad) * len - originX;
        const op = 1 - (Math.abs((yOffset * 2) / vh) ** 1.15) * 1.2;
        line.opacity = Math.max(op, 0);
        line.hidden = op <= -1.5;
      };

      const out = new Array(count);
      for (let i = 0; i < count; i += 1) {
        out[i] = { top: 0, extraTop: 0, left: 0, scale: 1, rotate: 0, delay: 0, opacity: 1, hidden: false };
      }
      const isInter = (i) => Boolean(flags[i]);
      const isActiveInter = (i) => isInter(i) && i === current && !scrollingMode;
      const hAt = (i) => {
        if (isInter(i)) return isActiveInter(i) ? Math.round(fs * 1.4) : 0;
        return Math.max(fs * 0.9, Number(list[i]) || fs * 1.25);
      };
      const gapAfter = (i) => (isInter(i) && !isActiveInter(i)) ? 0 : space;

      out[current].top = ch * 0.5 - hAt(current) / 2;
      out[current].scale = 1;
      out[current].delay = delayByOffset(0);

      for (let i = current - 1; i >= 0; i -= 1) {
        out[i].scale = scaleByOffset(current - i);
        const scaledH = hAt(i) * out[i].scale;
        out[i].top = out[i + 1].top - scaledH - gapAfter(i);
        out[i].delay = delayByOffset(i - current);
        setRotateTransform(out[i], out[current].top - out[i].top, scaledH);
      }
      for (let i = current + 1; i < count; i += 1) {
        out[i].scale = scaleByOffset(i - current);
        const prevScaledH = hAt(i - 1) * out[i - 1].scale;
        out[i].top = out[i - 1].top + prevScaledH + gapAfter(i - 1);
        out[i].delay = delayByOffset(i - current);
        setRotateTransform(out[i], out[current].top - out[i].top, hAt(i) * out[i].scale);
      }
      return out;
    }

    const musicRnpUi = {
      lastSig: '',
      heights: [],
      activeIdx: -1,
      focusIdx: -1,
      prevFocusIdx: 0,
      lastCfgSig: '',
      scrollingMode: false,
      scrollingFocusIdx: 0,
      exitScrollTimer: null,
      wheelBound: false,
    };

    function syncMusicRnpLayout() {
      const stage = document.getElementById('musicRnpStage');
      if (!stage) return;
      const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
      const panel = document.getElementById('musicIslandPanel');
      if (vw <= 820) {
        if (panel) panel.style.removeProperty('--mi-s2-panel-left');
        const panelBottom = (panel && panel.offsetHeight > 0) ? (panel.offsetTop + panel.offsetHeight) : 240;
        const top = Math.round(panelBottom + 14);
        stage.style.setProperty('--mi-rnp-top', `${top}px`);
        stage.style.setProperty('--mi-rnp-bottom', '20px');
        stage.style.setProperty('--mi-rnp-left', '20px');
        stage.style.setProperty('--mi-rnp-right', '20px');
        return;
      }
      // Use offsetWidth (untransformed layout width) so opening scale(0.95)->scale(1) does not shift layout after open
      const rawPanelW = panel ? panel.offsetWidth : 0;
      const panelWidth = rawPanelW > 120 ? rawPanelW : Math.min(360, vw * 0.35);
      const cfgGap = getMusicRnpConfig().gap;
      const baseLyricsWidth = Math.round(Math.min(560, Math.max(320, vw * 0.36)));
      const effectiveGap = Math.max(0, Math.min(cfgGap, Math.max(0, Math.round(vw - 48 - panelWidth - 280))));
      const lyricsWidth = Math.min(baseLyricsWidth, Math.max(280, Math.round(vw - 48 - panelWidth - effectiveGap)));
      const totalW = panelWidth + effectiveGap + lyricsWidth;
      const groupLeft = Math.max(24, Math.round((vw - totalW) / 2));
      if (panel) panel.style.setProperty('--mi-s2-panel-left', `${groupLeft}px`);
      stage.style.setProperty('--mi-rnp-top', '44px');
      stage.style.setProperty('--mi-rnp-bottom', '8px');
      stage.style.setProperty('--mi-rnp-left', `${groupLeft + Math.round(panelWidth) + effectiveGap}px`);
      stage.style.setProperty('--mi-rnp-right', `${groupLeft}px`);
    }

    function _clearRnpScrollTimer() {
      if (musicRnpUi.exitScrollTimer) {
        clearTimeout(musicRnpUi.exitScrollTimer);
        musicRnpUi.exitScrollTimer = null;
      }
    }

    function _buildRnpWordsHtml(words, fallbackText) {
      if (!Array.isArray(words) || !words.length) return escapeHtml(fallbackText || '');
      let out = '';
      for (let i = 0; i < words.length; i += 1) {
        const w = words[i];
        if (!w) continue;
        const wt = Math.max(0, Math.round(Number(w.timeMs) || 0));
        const wd = Math.max(0, Math.round(Number(w.durationMs) || 0));
        out += `<span class="mi-rnp-kword" data-wt="${wt}" data-wd="${wd}">${escapeHtml(w.text || '')}</span>`;
      }
      return out || escapeHtml(fallbackText || '');
    }

    function updateRnpKaraokeSweep(forcedLyricPosMs) {
      const stage = document.getElementById('musicRnpStage');
      if (!stage || !stage.classList.contains('open')) return;
      const m = state.music;
      const cfg = getMusicRnpConfig();
      if (!m || !m.hasWordLyrics || cfg.karaokeAnim === 'off') return;
      const reduced = typeof isMotionReduced === 'function' && isMotionReduced();
      const lyricPosMs = Number.isFinite(forcedLyricPosMs)
        ? forcedLyricPosMs
        : getLyricSyncedPosMs(getInterpolatedMusicPosMs());
      const curLine = stage.querySelector('.mi-rnp-line.is-current');
      if (!curLine) return;
      const spans = curLine.querySelectorAll('.mi-rnp-kword');
      if (!spans.length) return;
      const isSlide = cfg.karaokeAnim === 'slide';
      for (let i = 0; i < spans.length; i += 1) {
        const sp = spans[i];
        const wt = Number(sp.getAttribute('data-wt')) || 0;
        const wd = Math.max(1, Number(sp.getAttribute('data-wd')) || 1);
        let ratio = 0;
        let singing = false;
        let sung = false;
        if (lyricPosMs >= wt + wd) {
          ratio = 1;
          sung = true;
        } else if (lyricPosMs >= wt) {
          ratio = reduced ? 1 : Math.min(1, Math.max(0, (lyricPosMs - wt) / wd));
          singing = !reduced;
          sung = reduced;
        }
        if (isSlide) {
          const pctStr = `${(ratio * 100).toFixed(1)}%`;
          if (sp.style.getPropertyValue('--kw-p') !== pctStr) {
            sp.style.setProperty('--kw-p', pctStr);
          }
          sp.style.opacity = '';
          sp.style.transform = reduced ? '' : (ratio > 0 ? `translateY(${(-ratio * 1.5).toFixed(2)}px)` : '');
          sp.classList.toggle('is-singing', singing);
          sp.classList.toggle('is-sung', sung);
        } else {
          const op = (0.4 + 0.6 * ratio).toFixed(3);
          const ty = reduced ? 0 : (-ratio * 2.5);
          if (sp.style.opacity !== op) sp.style.opacity = op;
          const tf = ty ? `translateY(${ty.toFixed(2)}px)` : '';
          if (sp.style.transform !== tf) sp.style.transform = tf;
          sp.classList.remove('is-singing', 'is-sung');
        }
      }
    }

    function _resetRnpWordStyles(lineEl) {
      if (!lineEl) return;
      const spans = lineEl.querySelectorAll('.mi-rnp-kword');
      for (let i = 0; i < spans.length; i += 1) {
        spans[i].style.opacity = '';
        spans[i].style.transform = '';
        spans[i].style.removeProperty('--kw-p');
        spans[i].classList.remove('is-singing', 'is-sung');
      }
    }

    function renderMusicRnpLyrics(posMs, { instant = false, force = false } = {}) {
      const stage = document.getElementById('musicRnpStage');
      const listEl = document.getElementById('miRnpLyrics');
      if (!stage || !listEl) return;

      const isStyle2 = getMusicLyricsStyle() === 'style2';
      if (!musicIslandUi.open || !isStyle2) {
        stage.classList.remove('open');
        stage.setAttribute('aria-hidden', 'true');
        musicRnpUi.scrollingMode = false;
        _clearRnpScrollTimer();
        return;
      }

      const m = state.music;
      const cfg = getMusicRnpConfig();
      const reduced = typeof isMotionReduced === 'function' && isMotionReduced();
      stage.classList.add('open');
      stage.setAttribute('aria-hidden', 'false');
      stage.classList.toggle('is-paused', !m || !m.isPlaying);
      stage.classList.toggle('is-scrolling', Boolean(musicRnpUi.scrollingMode));
      stage.classList.toggle('is-rotate', Boolean(cfg.rotate));
      stage.classList.toggle('rnp-karaoke-off', cfg.karaokeAnim === 'off');
      stage.classList.toggle('rnp-karaoke-float', cfg.karaokeAnim === 'float');
      stage.classList.toggle('rnp-karaoke-slide', cfg.karaokeAnim === 'slide');
      listEl.style.fontSize = `${cfg.fontSize}px`;
      syncMusicRnpLayout();

      const rawLines = Array.isArray(m && m.lyrics) ? m.lyrics : [];
      if (!m || !m.hasTrack || !rawLines.length) {
        const emptySig = `${m && m.trackKey ? m.trackKey : ''}|empty`;
        if (musicRnpUi.lastSig !== emptySig) {
          musicRnpUi.lastSig = emptySig;
          musicRnpUi.heights = [];
          musicRnpUi.interludeFlags = [];
          musicRnpUi.activeIdx = -1;
          musicRnpUi.focusIdx = -1;
          listEl.innerHTML = `<div class="mi-rnp-empty">${m && m.hasTrack ? '暂无歌词' : '未在播放'}</div>`;
        }
        return;
      }

      const lines = buildDisplayLinesWithInterludes(rawLines);
      const interludeFlags = lines.map((l) => Boolean(l && l.isInterlude));
      musicRnpUi.interludeFlags = interludeFlags;
      const canSeek = Boolean(m.capabilities && m.capabilities.seek);
      const useWord = Boolean(cfg.karaokeAnim !== 'off' && m.hasWordLyrics);
      const sig = `${m.trackKey || ''}|${lines.length}|${canSeek ? 1 : 0}|${useWord ? 1 : 0}|${cfg.karaokeAnim}`;
      let rebuilt = false;
      if (musicRnpUi.lastSig !== sig) {
        musicRnpUi.lastSig = sig;
        let html = '';
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (line && line.isInterlude) {
            html += `<div class="mi-rnp-line is-interlude" data-rnp-idx="${i}">${_buildInterludeDotsHtml(line)}</div>`;
            continue;
          }
          const text = String((line && line.text) || '');
          const mainInner = useWord ? _buildRnpWordsHtml(line && line.words, text) : escapeHtml(text);
          const transHtml = line && line.translation
            ? `<div class="mi-rnp-trans">${escapeHtml(line.translation)}</div>`
            : '';
          const clickAttr = canSeek && !(line && line.untimed)
            ? ` onclick="musicRnpJumpToLine(${Number(line.timeMs) || 0})"`
            : '';
          html += `<div class="mi-rnp-line" data-rnp-idx="${i}"${clickAttr}><div class="mi-rnp-main">${mainInner}</div>${transHtml}</div>`;
        }
        listEl.innerHTML = html;
        rebuilt = true;
      }

      const nodes = listEl.querySelectorAll('.mi-rnp-line');
      const containerW = listEl.clientWidth || 0;
      const cfgSig = `${cfg.fontSize}|${cfg.zoom ? 1 : 0}|${cfg.rotate ? 1 : 0}|${cfg.curvature}|${cfg.stagger ? 1 : 0}|${containerW}|${listEl.clientHeight || 0}`;
      const needMeasure = rebuilt || cfgSig !== musicRnpUi.lastCfgSig || musicRnpUi.heights.length !== nodes.length;
      if (needMeasure) {
        const heights = new Array(nodes.length);
        for (let i = 0; i < nodes.length; i += 1) {
          heights[i] = interludeFlags[i] ? 0 : (nodes[i].offsetHeight || Math.round(cfg.fontSize * 1.35));
        }
        musicRnpUi.heights = heights;
      }

      const lyricPosMs = getLyricSyncedPosMs(posMs);
      const activeIdx = Math.max(0, findActiveLyricIndex(lines, lyricPosMs));
      const lookaheadMs = cfg.stagger && !musicRnpUi.scrollingMode ? 200 : 0;
      const scrollFocusIdx = musicRnpUi.scrollingMode
        ? Math.min(Math.max(musicRnpUi.scrollingFocusIdx, 0), Math.max(0, nodes.length - 1))
        : Math.max(0, findActiveLyricIndex(lines, lyricPosMs + lookaheadMs));

      const focusChanged = rebuilt || force || needMeasure || scrollFocusIdx !== musicRnpUi.focusIdx;
      const activeChanged = rebuilt || activeIdx !== musicRnpUi.activeIdx;
      const prevFocus = rebuilt ? scrollFocusIdx : (musicRnpUi.focusIdx >= 0 ? musicRnpUi.focusIdx : scrollFocusIdx);

      if (activeChanged) {
        for (let i = 0; i < nodes.length; i += 1) {
          const isCur = i === activeIdx;
          if (!isCur && nodes[i].classList.contains('is-current')) {
            _resetRnpWordStyles(nodes[i]);
          }
          nodes[i].classList.toggle('is-current', isCur);
        }
        musicRnpUi.activeIdx = activeIdx;
      }

      if (focusChanged) {
        const transforms = computeMusicRnpTransforms({
          heights: musicRnpUi.heights,
          interludeFlags,
          focusIdx: scrollFocusIdx,
          containerHeight: listEl.clientHeight || 560,
          viewportHeight: (typeof window !== 'undefined' && window.innerHeight) || 720,
          fontSize: cfg.fontSize,
          zoom: cfg.zoom,
          rotate: cfg.rotate,
          curvature: cfg.curvature,
          stagger: cfg.stagger,
          prevFocusIdx: prevFocus,
          scrollingMode: musicRnpUi.scrollingMode,
        });
        const noAnim = instant || rebuilt || reduced;
        for (let i = 0; i < nodes.length; i += 1) {
          const tr = transforms[i];
          const el = nodes[i];
          const tx = tr.left ? `translateX(${tr.left.toFixed(1)}px) ` : '';
          const ty = `translateY(${(tr.top + (tr.extraTop || 0)).toFixed(1)}px)`;
          const sc = ` scale(${tr.scale.toFixed(3)})`;
          const rot = tr.rotate ? ` rotate(${tr.rotate.toFixed(2)}deg)` : '';
          el.style.transform = `${tx}${ty}${sc}${rot}`;
          el.style.opacity = tr.opacity.toFixed(3);
          el.style.visibility = tr.hidden ? 'hidden' : 'visible';
          el.style.pointerEvents = (tr.hidden || tr.opacity <= 0.02) ? 'none' : '';
          if (noAnim) {
            el.style.transitionDuration = '0ms';
            el.style.transitionDelay = '0ms';
          } else {
            el.style.transitionDuration = '500ms';
            el.style.transitionDelay = `${tr.delay}ms`;
          }
        }
        if (noAnim && nodes.length && !reduced) {
          void listEl.offsetHeight;
          for (let i = 0; i < nodes.length; i += 1) {
            nodes[i].style.transitionDuration = '';
          }
        }
        musicRnpUi.prevFocusIdx = scrollFocusIdx;
        musicRnpUi.focusIdx = scrollFocusIdx;
        musicRnpUi.lastCfgSig = cfgSig;
      }

      updateRnpKaraokeSweep(lyricPosMs);
      updateInterludeDots(lyricPosMs);
      if (activeChanged && typeof syncKaraokeRaf === 'function') syncKaraokeRaf();
    }

    function musicRnpJumpToLine(timeMs) {
      musicRnpUi.scrollingMode = false;
      _clearRnpScrollTimer();
      seekMusicToMs(Number(timeMs) || 0);
    }

    function initMusicRnpWheel() {
      if (musicRnpUi.wheelBound) return;
      const stage = document.getElementById('musicRnpStage');
      if (!stage || typeof stage.addEventListener !== 'function') return;
      musicRnpUi.wheelBound = true;
      stage.addEventListener('wheel', (ev) => {
        if (!musicIslandUi.open || getMusicLyricsStyle() !== 'style2') return;
        const m = state.music;
        const rawLines = Array.isArray(m && m.lyrics) ? m.lyrics : [];
        if (!rawLines.length) return;
        const dispLines = buildDisplayLinesWithInterludes(rawLines);
        if (!dispLines.length) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (!musicRnpUi.scrollingMode) {
          musicRnpUi.scrollingFocusIdx = Math.max(0, musicRnpUi.focusIdx >= 0 ? musicRnpUi.focusIdx : musicRnpUi.activeIdx);
          musicRnpUi.scrollingMode = true;
        }
        const delta = ev.deltaY > 0 ? 1 : -1;
        let nextIdx = musicRnpUi.scrollingFocusIdx;
        for (let step = nextIdx + delta; step >= 0 && step < dispLines.length; step += delta) {
          if (!dispLines[step].isInterlude) {
            nextIdx = step;
            break;
          }
        }
        musicRnpUi.scrollingFocusIdx = nextIdx;
        renderMusicRnpLyrics(getInterpolatedMusicPosMs(), { force: true });
        _clearRnpScrollTimer();
        musicRnpUi.exitScrollTimer = setTimeout(() => {
          musicRnpUi.exitScrollTimer = null;
          musicRnpUi.scrollingMode = false;
          renderMusicRnpLyrics(getInterpolatedMusicPosMs(), { force: true });
        }, 2500);
      }, { passive: false });
    }

    function syncMusicDisplayModeUi() {
      const panel = document.getElementById('musicIslandPanel');
      const backdrop = document.getElementById('musicIslandBackdrop');
      const isStyle2 = getMusicLyricsStyle() === 'style2';
      if (panel) panel.classList.toggle('style2-mode', isStyle2);
      if (backdrop) backdrop.classList.toggle('style2-mode', isStyle2);
      const posMs = getInterpolatedMusicPosMs();
      if (isStyle2) {
        const s1 = document.getElementById('musicStageLyrics');
        if (s1) s1.classList.remove('open');
        clearMusicStageLyrics({ immediate: true });
        syncMusicRnpLayout();
        renderMusicRnpLyrics(posMs, { instant: true, force: true });
      } else {
        const s2 = document.getElementById('musicRnpStage');
        if (s2) {
          s2.classList.remove('open');
          s2.setAttribute('aria-hidden', 'true');
        }
        renderMusicLyrics(posMs, { instant: true });
        syncMusicStageLayout();
        syncMusicStageLyrics(posMs, { force: true });
      }
      syncKaraokeRaf();
    }

    function syncMusicStageLyrics(posMs, { force = false } = {}) {
      const stage = document.getElementById('musicStageLyrics');
      if (!stage) return;
      if (getMusicLyricsStyle() === 'style2') {
        stage.classList.remove('open');
        renderMusicRnpLyrics(posMs, { force });
        return;
      }
      const tlSlot = document.getElementById('miStageSlotTL');
      const brSlot = document.getElementById('miStageSlotBR');
      const reduced = typeof isMotionReduced === 'function' && isMotionReduced();

      if (!musicIslandUi.open || !isMusicStageLyricsEnabled()) {
        stage.classList.remove('open');
        musicStageUi.tlKey = '';
        musicStageUi.brKey = '';
        musicStageUi.tlDismissedKey = '';
        musicStageUi.brDismissedKey = '';
        musicStageUi.tlPrevMeta = null;
        musicStageUi.brPrevMeta = null;
        if (reduced) {
          clearMusicStageLyrics({ immediate: true });
        } else if (!musicStageUi.clearTimer) {
          musicStageUi.clearTimer = setTimeout(() => {
            musicStageUi.clearTimer = null;
            if (!musicIslandUi.open || !isMusicStageLyricsEnabled()) {
              if (tlSlot) tlSlot.innerHTML = '';
              if (brSlot) brSlot.innerHTML = '';
            }
          }, 340);
        }
        return;
      }

      if (musicStageUi.clearTimer) {
        clearTimeout(musicStageUi.clearTimer);
        musicStageUi.clearTimer = null;
      }

      const m = state.music;
      const lines = Array.isArray(m && m.lyrics) ? m.lyrics : [];
      const builtLines = buildDisplayLinesWithInterludes(lines);
      const displayLines = builtLines.map((l, idx) => ({
        origIdx: l.origIdx,
        dispIdx: idx,
        text: String(l.text || ''),
        trans: String(l.translation || '').trim(),
        timeMs: Number(l.timeMs) || 0,
        durationMs: l.durationMs,
        isInterlude: Boolean(l.isInterlude),
        words: !l.isInterlude && isEffectiveWordLyricsActive(m) && Array.isArray(l.words) ? l.words : null,
      }));
      if (!m || !m.hasTrack || !displayLines.length) {
        fadeOutStageSlot(tlSlot, { immediate: reduced });
        fadeOutStageSlot(brSlot, { immediate: reduced });
        stage.classList.remove('open');
        musicStageUi.tlKey = '';
        musicStageUi.brKey = '';
        musicStageUi.tlDismissedKey = '';
        musicStageUi.brDismissedKey = '';
        musicStageUi.tlPrevMeta = null;
        musicStageUi.brPrevMeta = null;
        return;
      }

      stage.classList.add('open');
      stage.classList.toggle('is-paused', !m.isPlaying);
      syncMusicStageLayout();

      const lyricPosMs = getLyricSyncedPosMs(posMs);
      const activeDispIdx = findActiveLyricIndex(displayLines, lyricPosMs);
      const curEntry = activeDispIdx >= 0 ? displayLines[activeDispIdx] : null;
      if (!curEntry) {
        setStageSlotLine(tlSlot, 'tlKey', null, { isCurrent: false, growDurSec: 9.5, reduced });
        setStageSlotLine(brSlot, 'brKey', null, { isCurrent: false, growDurSec: 9.5, reduced });
        return;
      }

      const curDispIdx = curEntry.dispIdx;
      const prevEntry = (curDispIdx > 0 && !displayLines[curDispIdx - 1].isInterlude)
        ? displayLines[curDispIdx - 1]
        : null;
      const toItem = (entry) => (entry ? {
        ...entry,
        key: entry.isInterlude
          ? `${m.trackKey || ''}|interlude|${entry.timeMs}`
          : `${m.trackKey || ''}|${entry.origIdx}|${entry.text}|${entry.words ? 1 : 0}`,
      } : null);
      const curItem = toItem(curEntry);
      const prevItem = toItem(prevEntry);

      const calcGrowDurSec = (dispIdx) => {
        const base = displayLines[dispIdx];
        const end = displayLines[dispIdx + 2];
        const stayMs = (base && end && end.timeMs > base.timeMs) ? (end.timeMs - base.timeMs) : 7500;
        return Math.max(5.2, Math.min(14.0, (stayMs + 1400) / 1000));
      };
      const calcLineTiming = (entry) => {
        if (!entry) return { lineDurMs: 3200, remainingMs: 3200 };
        const nextRaw = displayLines[entry.dispIdx + 1];
        const trackDurMs = Number(m.durationMs) || 0;
        let endMs;
        if (nextRaw && Number(nextRaw.timeMs) > entry.timeMs) {
          endMs = Number(nextRaw.timeMs);
        } else if (trackDurMs > entry.timeMs) {
          endMs = Math.min(trackDurMs, entry.timeMs + 7000);
        } else {
          endMs = entry.timeMs + 3400;
        }
        const lineDurMs = Math.max(650, endMs - entry.timeMs);
        const nowPosMs = Math.max(entry.timeMs, Number(lyricPosMs) || entry.timeMs);
        const remainingMs = Math.max(650, endMs - nowPosMs);
        return { lineDurMs, remainingMs };
      };

      const isEven = (curDispIdx % 2) === 0;
      const tlTarget = isEven ? curItem : prevItem;
      const brTarget = isEven ? prevItem : curItem;
      const tlIsCurrent = isEven;
      const brIsCurrent = !isEven;
      const tlTiming = calcLineTiming(tlTarget);
      const brTiming = calcLineTiming(brTarget);
      const curTiming = calcLineTiming(curEntry);
      const prevFadeStartMs = calcPrevFadeStartMs(curTiming.lineDurMs);
      const prevEndedAtPosMs = curEntry.timeMs;

      if (force) {
        if (!tlSlot || !tlSlot.querySelector('.mi-stage-line:not(.is-leaving)')) musicStageUi.tlKey = '';
        if (!brSlot || !brSlot.querySelector('.mi-stage-line:not(.is-leaving)')) musicStageUi.brKey = '';
      }

      setStageSlotLine(tlSlot, 'tlKey', tlTarget, {
        isCurrent: tlIsCurrent,
        growDurSec: tlTarget ? calcGrowDurSec(tlTarget.dispIdx) : 9.5,
        lineDurMs: tlTiming.lineDurMs,
        remainingMs: tlTiming.remainingMs,
        prevFadeStartMs,
        prevEndedAtPosMs,
        lyricPosMs,
        reduced,
      });
      setStageSlotLine(brSlot, 'brKey', brTarget, {
        isCurrent: brIsCurrent,
        growDurSec: brTarget ? calcGrowDurSec(brTarget.dispIdx) : 9.5,
        lineDurMs: brTiming.lineDurMs,
        remainingMs: brTiming.remainingMs,
        prevFadeStartMs,
        prevEndedAtPosMs,
        lyricPosMs,
        reduced,
      });
    }

    function renderMusicDeviceMenu() {
      const m = state.music || {};
      const menuEl = document.getElementById('miDeviceMenu');
      const btnEl = document.getElementById('miDeviceBtn');
      const sel = m.selectedSerial || 'auto';
      const devices = Array.isArray(m.devices) ? m.devices : [];
      if (btnEl) {
        btnEl.classList.toggle('locked', sel !== 'auto');
        btnEl.classList.toggle('menu-open', Boolean(musicIslandUi.deviceMenuOpen));
        if (sel === 'auto') {
          btnEl.title = m.deviceName ? `识别设备：智能选择（当前 ${m.deviceName}）` : '识别设备：智能选择';
        } else {
          const hit = devices.find((d) => d.serial === sel);
          btnEl.title = `识别设备：已锁定 ${(hit && hit.label) || m.deviceName || sel}`;
        }
        btnEl.setAttribute('aria-expanded', musicIslandUi.deviceMenuOpen ? 'true' : 'false');
      }
      if (!menuEl) return;
      menuEl.classList.toggle('open', Boolean(musicIslandUi.deviceMenuOpen));
      let html = `<button type="button" class="mi-device-opt${sel === 'auto' ? ' selected' : ''}" role="menuitem" onclick="selectMusicDevice('auto')">` +
        `<span class="mi-device-opt-name">智能选择（优先播放中）</span>` +
        `<span class="mi-device-opt-check">${sel === 'auto' ? '✓' : ''}</span></button>`;
      for (const d of devices) {
        const active = sel === d.serial;
        const safeSer = escapeHtml(d.serial).replace(/'/g, '&#39;');
        html += `<button type="button" class="mi-device-opt${active ? ' selected' : ''}" role="menuitem" onclick="selectMusicDevice('${safeSer}')">` +
          `<span class="mi-device-opt-name">${escapeHtml(d.label || d.serial)}</span>` +
          `<span class="mi-device-opt-check">${active ? '✓' : ''}</span></button>`;
      }
      menuEl.innerHTML = html;
    }

    function toggleMusicDeviceMenu(ev) {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      musicIslandUi.deviceMenuOpen = !musicIslandUi.deviceMenuOpen;
      renderMusicDeviceMenu();
    }

    function closeMusicDeviceMenu() {
      if (!musicIslandUi.deviceMenuOpen) return;
      musicIslandUi.deviceMenuOpen = false;
      const menuEl = document.getElementById('miDeviceMenu');
      const btnEl = document.getElementById('miDeviceBtn');
      if (menuEl) menuEl.classList.remove('open');
      if (btnEl) {
        btnEl.classList.remove('menu-open');
        btnEl.setAttribute('aria-expanded', 'false');
      }
    }

    async function selectMusicDevice(serial) {
      closeMusicDeviceMenu();
      try {
        const res = await api('/api/adb/music/device', 'POST', { serial: serial || 'auto' });
        if (res && res.music) applyMusicState(res.music);
      } catch (err) {
        showToast(err && err.message ? err.message : '切换识别设备失败');
      }
    }

    function updateMusicProgressUi() {
      const m = state.music;
      if (!m || !m.hasTrack) return;
      const posMs = getInterpolatedMusicPosMs();
      const durMs = Math.max(0, Number(m.durationMs) || 0);
      const pct = durMs > 0 ? Math.max(0, Math.min(100, (posMs / durMs) * 100)) : 0;

      const fill = document.getElementById('miProgressFill');
      const thumb = document.getElementById('miProgressThumb');
      const curEl = document.getElementById('miTimeCur');
      const durEl = document.getElementById('miTimeDur');
      const bar = document.getElementById('miProgressBar');
      if (fill) fill.style.width = `${pct}%`;
      if (thumb) thumb.style.left = `${pct}%`;
      if (curEl) curEl.textContent = formatMusicTime(posMs);
      if (durEl) durEl.textContent = formatMusicTime(durMs);
      if (bar && typeof bar.setAttribute === 'function') {
        bar.setAttribute('aria-valuenow', String(Math.round(pct)));
      }

      const lines = Array.isArray(m.lyrics) ? m.lyrics : [];
      const lyricPosMs = getLyricSyncedPosMs(posMs);
      const activeIdx = findActiveLyricIndex(lines, lyricPosMs);
      const pillText = document.getElementById('miPillText');
      const pillInner = document.getElementById('miPillTextInner') || pillText;
      if (pillInner) {
        const pillTextMode = (state.appPrefs && state.appPrefs.musicPillTextMode)
          || (typeof localStorage !== 'undefined' && localStorage.getItem('vivo_mi_pill_text_mode'))
          || 'lyric';
        const lyricLine = pillTextMode !== 'title' && m.isPlaying && activeIdx >= 0 && lines[activeIdx]
          ? String(lines[activeIdx].text || '').trim()
          : '';
        const fallback = [m.trackName, m.artistName].filter(Boolean).join(' · ') || '正在播放';
        const nextPillText = lyricLine || fallback;
        if (pillInner.textContent !== nextPillText) {
          pillInner.textContent = nextPillText;
          if (pillText && musicIslandUi.lastPillLyricText && !(typeof isMotionReduced === 'function' && isMotionReduced())) {
            pillText.classList.remove('lyric-in');
            void pillText.offsetWidth;
            pillText.classList.add('lyric-in');
          }
          musicIslandUi.lastPillLyricText = nextPillText;
          syncMusicPillMarquee(true);
        }
      }
      if (musicIslandUi.open) {
        if (getMusicLyricsStyle() === 'style2') {
          const dispLines = buildDisplayLinesWithInterludes(lines);
          const cfg = getMusicRnpConfig();
          const lookaheadMs = cfg.stagger && !musicRnpUi.scrollingMode ? 200 : 0;
          const curRnpIdx = Math.max(0, findActiveLyricIndex(dispLines, lyricPosMs));
          const scrollFocusIdx = musicRnpUi.scrollingMode
            ? musicRnpUi.scrollingFocusIdx
            : Math.max(0, findActiveLyricIndex(dispLines, lyricPosMs + lookaheadMs));
          if (curRnpIdx !== musicRnpUi.activeIdx || scrollFocusIdx !== musicRnpUi.focusIdx) {
            renderMusicRnpLyrics(posMs);
          } else {
            updateRnpKaraokeSweep(lyricPosMs);
            updateInterludeDots(lyricPosMs);
          }
        } else {
          const stageEl = document.getElementById('musicStageLyrics');
          if (stageEl) stageEl.classList.toggle('is-paused', !m.isPlaying);
          checkPreviousStageLyricAutoFade(lyricPosMs);
          const dispLines = buildDisplayLinesWithInterludes(lines);
          const dispIdx = findActiveLyricIndex(dispLines, lyricPosMs);
          if (activeIdx !== musicIslandUi.activeLyricIdx || dispIdx !== musicStageUi.lastDispIdx) {
            musicStageUi.lastDispIdx = dispIdx;
            renderMusicLyrics(posMs);
            syncKaraokeRaf();
          } else {
            updateKaraokeWordSweep(lyricPosMs);
            updateInterludeDots(lyricPosMs);
          }
        }
      }
    }

    const musicAccentCache = new Map();
    let musicLastCoverPalette = null;
    let musicAccentFallbackTimer = null;

    function clearMusicAccentFallbackTimer() {
      if (musicAccentFallbackTimer) {
        clearTimeout(musicAccentFallbackTimer);
        musicAccentFallbackTimer = null;
      }
    }

    function scheduleMusicAccentFallback(delayMs = 2600) {
      if (musicAccentFallbackTimer) return;
      const ms = Math.max(400, Number(delayMs) || 2600);
      musicAccentFallbackTimer = setTimeout(() => {
        musicAccentFallbackTimer = null;
        if (getCurrentMusicCoverPalette()) return;
        musicLastCoverPalette = null;
        if (typeof applyMusicAccentColor === 'function') {
          applyMusicAccentColor({ allowHold: false });
        }
      }, ms);
    }
    const MATERIAL_YOU_MUSIC = {
      lightnessDark: 74,      // Vivid soft Material You pastel on dark glass (never chalky white)
      lightnessLight: 60,     // Fresh colored pastel on light glass (aligned perceptually with dark mode)
      lightnessGlowLight: 64, // Clearly visible pastel touch glow & wave in light mode
      satMin: 42,             // Prevents muted covers collapsing into dull beige/gray
      satMax: 76,             // Keeps vivid covers soft and harmonious
      satScale: 0.94,         // Preserves true cover color richness
      vividDamp: 0.35,        // Gentle dampening for hyper-saturated covers
      hueShiftDeg: 25,        // GLASS.hueShift = 0.07 (~25.2 deg secondary gradient shift)
      neutralDark: [219, 219, 224],  // MY.neutral [0.86, 0.86, 0.88]
      neutralLight: [148, 154, 172],
    };
    const musicVizState = {
      es: null,
      raf: 0,
      mode: 'ambient', // 'live' | 'ambient'
      rms: 0,
      bands: new Array(12).fill(0),
      smoothBands: new Array(12).fill(0),
      smoothRms: 0,
      amp: 0,
      phase: 0,
      lastFrameTs: 0,
      accentRgb: null,
      accentSecRgb: null,
      curRgb: null,
      curSecRgb: null,
      accentStrength: 1,
    };

    function _hslToRgb(h, s, l) {
      const hh = ((h % 360) + 360) % 360;
      const ss = Math.max(0, Math.min(1, s / 100));
      const ll = Math.max(0, Math.min(1, l / 100));
      const c = (1 - Math.abs(2 * ll - 1)) * ss;
      const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
      const m = ll - c / 2;
      let r = 0, g = 0, b = 0;
      if (hh < 60) { r = c; g = x; }
      else if (hh < 120) { r = x; g = c; }
      else if (hh < 180) { g = c; b = x; }
      else if (hh < 240) { g = x; b = c; }
      else if (hh < 300) { r = x; b = c; }
      else { r = c; b = x; }
      return [
        Math.round((r + m) * 255),
        Math.round((g + m) * 255),
        Math.round((b + m) * 255),
      ];
    }

    function _rgbToHex(r, g, b) {
      const toH = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
      return `#${toH(r)}${toH(g)}${toH(b)}`;
    }

    function _hexToRgbArr(hex) {
      const m = String(hex || '').trim().match(/^#([0-9a-f]{6})$/i);
      if (!m) return null;
      const n = parseInt(m[1], 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }

    function _hueDiffDeg(h1, h2) {
      const d = Math.abs((((h1 - h2) % 360) + 540) % 360 - 180);
      return d;
    }

    function materialYouMusicTint(baseHex, secHex, theme) {
      const baseRgb = _hexToRgbArr(baseHex);
      if (!baseRgb) return null;
      const spread = (Math.max(baseRgb[0], baseRgb[1], baseRgb[2]) - Math.min(baseRgb[0], baseRgb[1], baseRgb[2])) / 255;
      const isLight = theme === 'light';
      if (spread < 0.04) {
        if (isLight) {
          return {
            isNeutral: true,
            h: 225,
            outS: 14,
            secH: 235,
            secS: 12,
            accentHex: _rgbToHex(...MATERIAL_YOU_MUSIC.neutralLight),
            accentRgbStr: MATERIAL_YOU_MUSIC.neutralLight.join(', '),
            onAccentHex: '#ffffff',
            accentTextHex: '#52586b',
            glowHex: '#aeb4c6',
            waveRgb: [168, 174, 192],
            waveSecRgb: [184, 189, 206],
            strength: 0.80,
          };
        }
        return {
          isNeutral: true,
          h: 225,
          outS: 12,
          secH: 235,
          secS: 10,
          accentHex: _rgbToHex(...MATERIAL_YOU_MUSIC.neutralDark),
          accentRgbStr: MATERIAL_YOU_MUSIC.neutralDark.join(', '),
          onAccentHex: '#1b1d24',
          accentTextHex: '#e4e5ec',
          glowHex: _rgbToHex(...MATERIAL_YOU_MUSIC.neutralDark),
          waveRgb: [...MATERIAL_YOU_MUSIC.neutralDark],
          waveSecRgb: [196, 200, 214],
          strength: 0.85,
        };
      }

      const { h, s } = hexToHsl(baseHex);
      const outS = Math.max(MATERIAL_YOU_MUSIC.satMin, Math.min(MATERIAL_YOU_MUSIC.satMax, s * MATERIAL_YOU_MUSIC.satScale));
      const vivid = Math.max(0, Math.min(1, (outS - 28) / 47));
      const strength = 1 - MATERIAL_YOU_MUSIC.vividDamp * vivid;

      let secH = (h + MATERIAL_YOU_MUSIC.hueShiftDeg) % 360;
      const secRgbArr = _hexToRgbArr(secHex);
      if (secRgbArr) {
        const secSpread = (Math.max(secRgbArr[0], secRgbArr[1], secRgbArr[2]) - Math.min(secRgbArr[0], secRgbArr[1], secRgbArr[2])) / 255;
        if (secSpread >= 0.04) {
          secH = hexToHsl(secHex).h;
        }
      }
      const secS = Math.max(MATERIAL_YOU_MUSIC.satMin, Math.min(MATERIAL_YOU_MUSIC.satMax, outS * 0.9));

      if (!isLight) {
        const accentRgb = _hslToRgb(h, outS, MATERIAL_YOU_MUSIC.lightnessDark);
        const accentTextRgb = _hslToRgb(h, Math.min(80, outS + 4), 78);
        const onAccentRgb = _hslToRgb(h, Math.min(46, outS), 16);
        const waveSecRgb = _hslToRgb(secH, secS, 72);
        const accentHex = _rgbToHex(accentRgb[0], accentRgb[1], accentRgb[2]);
        return {
          isNeutral: false,
          h,
          outS,
          secH,
          secS,
          accentHex,
          accentRgbStr: `${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}`,
          onAccentHex: _rgbToHex(onAccentRgb[0], onAccentRgb[1], onAccentRgb[2]),
          accentTextHex: _rgbToHex(accentTextRgb[0], accentTextRgb[1], accentTextRgb[2]),
          glowHex: accentHex,
          waveRgb: accentRgb,
          waveSecRgb,
          strength,
        };
      }

      const isBrightHue = h >= 48 && h <= 155;
      const accentL = isBrightHue ? 50 : MATERIAL_YOU_MUSIC.lightnessLight;
      const accentS = Math.max(46, Math.min(78, outS + 4));
      const accentRgb = _hslToRgb(h, accentS, accentL);
      const relY = (0.2126 * accentRgb[0] + 0.7152 * accentRgb[1] + 0.0722 * accentRgb[2]) / 255;
      const onAccentHex = relY > 0.74
        ? _rgbToHex(..._hslToRgb(h, Math.min(44, outS), 18))
        : '#ffffff';
      const accentTextL = isBrightHue ? 40 : 47;
      const accentTextS = Math.max(48, Math.min(80, outS + 6));
      const accentTextRgb = _hslToRgb(h, accentTextS, accentTextL);
      const glowRgb = _hslToRgb(h, Math.max(44, Math.min(76, outS)), MATERIAL_YOU_MUSIC.lightnessGlowLight);
      const waveRgb = _hslToRgb(h, Math.max(44, Math.min(76, outS)), 62);
      const waveSecRgb = _hslToRgb(secH, Math.max(40, Math.min(72, secS)), 66);
      return {
        isNeutral: false,
        h,
        outS,
        secH,
        secS,
        accentHex: _rgbToHex(accentRgb[0], accentRgb[1], accentRgb[2]),
        accentRgbStr: `${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}`,
        onAccentHex,
        accentTextHex: _rgbToHex(accentTextRgb[0], accentTextRgb[1], accentTextRgb[2]),
        glowHex: _rgbToHex(glowRgb[0], glowRgb[1], glowRgb[2]),
        waveRgb,
        waveSecRgb,
        strength,
      };
    }

    function extractCoverAccentColor(imgEl) {
      if (!imgEl || !imgEl.naturalWidth || !imgEl.naturalHeight) return null;
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
      try {
        const size = 32;
        const cv = document.createElement('canvas');
        cv.width = size;
        cv.height = size;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(imgEl, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        const vividBuckets = new Map();
        const softBuckets = new Map();
        let fallbackR = 0, fallbackG = 0, fallbackB = 0, fallbackCnt = 0;
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 180) continue;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          fallbackR += r; fallbackG += g; fallbackB += b; fallbackCnt += 1;
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const lum = (max + min) / 510;
          const sat = max === min ? 0 : (max - min) / (lum > 0.5 ? 510 - max - min : max + min);
          if (lum < 0.08 || lum > 0.92 || sat < 0.10) continue;
          const key = `${r >> 4},${g >> 4},${b >> 4}`;
          if (sat >= 0.18 && lum >= 0.10 && lum <= 0.90) {
            const prev = vividBuckets.get(key) || { w: 0, r: 0, g: 0, b: 0 };
            const w = Math.pow(sat, 1.35) * (1 - Math.abs(lum - 0.54) * 0.45);
            prev.w += w;
            prev.r += r * w;
            prev.g += g * w;
            prev.b += b * w;
            vividBuckets.set(key, prev);
          } else {
            const prev = softBuckets.get(key) || { w: 0, r: 0, g: 0, b: 0 };
            const w = (0.35 + sat * 0.65) * (1 - Math.abs(lum - 0.54) * 0.45);
            prev.w += w;
            prev.r += r * w;
            prev.g += g * w;
            prev.b += b * w;
            softBuckets.set(key, prev);
          }
        }
        const chosen = vividBuckets.size ? vividBuckets : softBuckets;
        const sorted = [...chosen.values()].sort((a, b) => b.w - a.w);
        if (sorted.length && sorted[0].w > 0) {
          const primary = _rgbToHex(sorted[0].r / sorted[0].w, sorted[0].g / sorted[0].w, sorted[0].b / sorted[0].w);
          const primaryH = hexToHsl(primary).h;
          let secondary = null;
          for (let i = 1; i < sorted.length; i += 1) {
            const item = sorted[i];
            if (!item || item.w <= 0) continue;
            const hex = _rgbToHex(item.r / item.w, item.g / item.w, item.b / item.w);
            if (_hueDiffDeg(primaryH, hexToHsl(hex).h) >= 35) {
              secondary = hex;
              break;
            }
          }
          return { primary, secondary };
        }
        if (fallbackCnt > 0) {
          return {
            primary: _rgbToHex(fallbackR / fallbackCnt, fallbackG / fallbackCnt, fallbackB / fallbackCnt),
            secondary: null,
          };
        }
      } catch (_) {}
      return null;
    }

    function _resolveAppAccentRgb() {
      const root = document.documentElement;
      if (typeof getComputedStyle === 'function' && root) {
        const raw = (getComputedStyle(root).getPropertyValue('--tg-accent') || getComputedStyle(root).getPropertyValue('--md-primary') || '').trim();
        const hexM = raw.match(/^#([0-9a-f]{6})$/i);
        if (hexM) {
          const n = parseInt(hexM[1], 16);
          return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
        }
        const rgbM = raw.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
        if (rgbM) return [Number(rgbM[1]), Number(rgbM[2]), Number(rgbM[3])];
        const hslM = raw.match(/hsl\(\s*([\d.]+)[,\s]+([\d.]+)%[,\s]+([\d.]+)%/i);
        if (hslM) return _hslToRgb(Number(hslM[1]), Number(hslM[2]), Number(hslM[3]));
      }
      return [96, 148, 255];
    }

    function getCurrentMusicCoverPalette() {
      const m = state.music;
      if (!m || !m.hasTrack || !m.coverUrl) return null;
      let palette = musicAccentCache.get(m.coverUrl) || null;
      if (typeof palette === 'string') {
        palette = { primary: palette, secondary: null };
      }
      if (!palette) {
        const candidates = [document.getElementById('miCover'), document.getElementById('miPillCover')];
        for (const img of candidates) {
          if (img && img.complete && img.naturalWidth > 0 && img.getAttribute('src') === m.coverUrl) {
            palette = extractCoverAccentColor(img);
            if (palette && palette.primary) {
              musicAccentCache.set(m.coverUrl, palette);
              if (musicAccentCache.size > 30) {
                const firstKey = musicAccentCache.keys().next().value;
                if (firstKey !== undefined) musicAccentCache.delete(firstKey);
              }
              break;
            }
          }
        }
      }
      return palette && palette.primary ? palette : null;
    }

    function syncGlobalAccentFromMusicCover(themeOverride, { allowHold = true } = {}) {
      if (typeof window === 'undefined' || !window.__miReady) {
        return { appliedFromCover: false, hex: DEFAULT_ACCENT_COLOR };
      }
      const curSource = (state.appPrefs && state.appPrefs.accentSource) || localStorage.getItem('vivo_accent_source') || 'manual';
      if (curSource !== 'music') {
        clearMusicAccentFallbackTimer();
        return { appliedFromCover: false, hex: localStorage.getItem('vivo_accent_color') || DEFAULT_ACCENT_COLOR };
      }
      const theme = themeOverride || (document.documentElement && document.documentElement.getAttribute('data-theme')) || 'dark';
      const fallbackHex = normalizeHexColor(
        (state.appPrefs && state.appPrefs.manualAccent) ||
        localStorage.getItem('vivo_manual_accent') ||
        DEFAULT_ACCENT_COLOR
      );
      const palette = getCurrentMusicCoverPalette();
      if (palette && palette.primary) {
        clearMusicAccentFallbackTimer();
        musicLastCoverPalette = palette;
        const tint = materialYouMusicTint(palette.primary, palette.secondary, theme);
        if (tint) {
          const targetHex = theme === 'light' ? tint.accentTextHex : tint.accentHex;
          localStorage.setItem('vivo_accent_color', targetHex);
          localStorage.setItem('vivo_accent_source', 'music');
          applyAccentColor(targetHex, theme, { skipMusicSync: true, musicTint: tint });
          return { appliedFromCover: true, hex: targetHex };
        }
      }
      if (allowHold && musicLastCoverPalette && musicLastCoverPalette.primary) {
        if (themeOverride) {
          const heldTint = materialYouMusicTint(musicLastCoverPalette.primary, musicLastCoverPalette.secondary, theme);
          if (heldTint) {
            const heldHex = theme === 'light' ? heldTint.accentTextHex : heldTint.accentHex;
            localStorage.setItem('vivo_accent_color', heldHex);
            localStorage.setItem('vivo_accent_source', 'music');
            applyAccentColor(heldHex, theme, { skipMusicSync: true, musicTint: heldTint });
          }
        }
        const m = state.music;
        scheduleMusicAccentFallback(m && m.hasTrack ? 2800 : 1800);
        return { appliedFromCover: true, held: true, hex: localStorage.getItem('vivo_accent_color') || fallbackHex };
      }
      clearMusicAccentFallbackTimer();
      localStorage.setItem('vivo_accent_color', fallbackHex);
      localStorage.setItem('vivo_accent_source', 'music');
      applyAccentColor(fallbackHex, theme, { skipMusicSync: true });
      return { appliedFromCover: false, hex: fallbackHex };
    }

    function applyMusicAccentColor({ allowHold = true } = {}) {
      if (!(typeof window !== 'undefined' && window.__miReady)) return;
      const panel = document.getElementById('musicIslandPanel');
      const pill = document.getElementById('musicIslandPill');
      const stage = document.getElementById('musicStageLyrics');
      const rnpStage = document.getElementById('musicRnpStage');
      const mode = (state.appPrefs && state.appPrefs.musicAccentMode) || 'cover';
      const theme = (document.documentElement && document.documentElement.getAttribute('data-theme')) || 'dark';
      const m = state.music;
      const removeMiVars = () => {
        for (const el of [panel, pill, stage, rnpStage]) {
          if (!el) continue;
          el.style.removeProperty('--mi-accent');
          el.style.removeProperty('--mi-accent-rgb');
          el.style.removeProperty('--mi-on-accent');
          el.style.removeProperty('--mi-accent-text');
          el.style.removeProperty('--mi-glow-accent');
        }
      };
      const clearOverride = (useHold = false) => {
        if (useHold && musicLastCoverPalette && musicLastCoverPalette.primary) {
          syncGlobalAccentFromMusicCover(undefined, { allowHold: true });
          scheduleMusicAccentFallback(m && m.hasTrack ? 2800 : 1800);
          return;
        }
        clearMusicAccentFallbackTimer();
        removeMiVars();
        syncGlobalAccentFromMusicCover(undefined, { allowHold: false });
        musicVizState.accentRgb = _resolveAppAccentRgb();
        musicVizState.accentSecRgb = null;
        musicVizState.accentStrength = 1;
      };
      if (mode === 'app') {
        removeMiVars();
        syncGlobalAccentFromMusicCover(undefined, { allowHold });
        musicVizState.accentRgb = _resolveAppAccentRgb();
        musicVizState.accentSecRgb = null;
        musicVizState.accentStrength = 1;
        return;
      }
      if (!m || !m.hasTrack || !m.coverUrl) {
        clearOverride(allowHold);
        return;
      }
      const palette = getCurrentMusicCoverPalette();
      if (!palette || !palette.primary) {
        clearOverride(allowHold);
        return;
      }
      clearMusicAccentFallbackTimer();
      musicLastCoverPalette = palette;
      syncGlobalAccentFromMusicCover(undefined, { allowHold: true });
      const tint = materialYouMusicTint(palette.primary, palette.secondary, theme);
      if (!tint) {
        removeMiVars();
        musicVizState.accentRgb = _resolveAppAccentRgb();
        musicVizState.accentSecRgb = null;
        musicVizState.accentStrength = 1;
        return;
      }
      for (const el of [panel, pill, stage, rnpStage]) {
        if (!el) continue;
        el.style.setProperty('--mi-accent', tint.accentHex);
        el.style.setProperty('--mi-accent-rgb', tint.accentRgbStr);
        el.style.setProperty('--mi-on-accent', tint.onAccentHex);
        el.style.setProperty('--mi-accent-text', tint.accentTextHex);
        el.style.setProperty('--mi-glow-accent', tint.glowHex);
      }
      musicVizState.accentRgb = tint.waveRgb;
      musicVizState.accentSecRgb = tint.waveSecRgb;
      musicVizState.accentStrength = tint.strength;
    }

    function connectMusicSpectrumStream() {
      if (musicVizState.es || typeof EventSource === 'undefined') return;
      try {
        const es = new EventSource('/api/adb/music/spectrum');
        musicVizState.es = es;
        es.addEventListener('spectrum', (ev) => {
          try {
            const p = JSON.parse(ev.data || '{}');
            musicVizState.mode = p.mode === 'live' ? 'live' : 'ambient';
            musicVizState.rms = Math.max(0, Math.min(1, Number(p.rms) || 0));
            if (Array.isArray(p.bands) && p.bands.length) {
              for (let i = 0; i < 12; i += 1) {
                musicVizState.bands[i] = Math.max(0, Math.min(1, Number(p.bands[i]) || 0));
              }
            }
          } catch (_) {}
        });
        es.onerror = () => {
          musicVizState.mode = 'ambient';
        };
      } catch (_) {}
    }

    function disconnectMusicSpectrumStream() {
      if (musicVizState.es) {
        try { musicVizState.es.close(); } catch (_) {}
        musicVizState.es = null;
      }
      musicVizState.mode = 'ambient';
      musicVizState.rms = 0;
      musicVizState.bands.fill(0);
    }

    function drawMusicWaveFrame(ts) {
      musicVizState.raf = 0;
      const cv = document.getElementById('miWaveCanvas');
      const panel = document.getElementById('musicIslandPanel');
      if (!cv || !panel || !musicIslandUi.open || (typeof isMotionReduced === 'function' && isMotionReduced())) {
        return;
      }
      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
      const w = panel.clientWidth || 460;
      const h = panel.clientHeight || 280;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const dt = musicVizState.lastFrameTs ? Math.min(0.08, (ts - musicVizState.lastFrameTs) / 1000) : 0.016;
      musicVizState.lastFrameTs = ts;

      const m = state.music;
      const playing = Boolean(m && m.hasTrack && m.isPlaying);
      const targetAmp = playing ? 1 : 0.04;
      musicVizState.amp += (targetAmp - musicVizState.amp) * Math.min(1, dt * 4.2);

      const isLive = playing && musicVizState.mode === 'live';
      const targetRms = isLive ? musicVizState.rms : (playing ? 0.34 : 0.03);
      musicVizState.smoothRms += (targetRms - musicVizState.smoothRms) * Math.min(1, dt * 8.5);
      for (let i = 0; i < 12; i += 1) {
        const tgt = isLive
          ? musicVizState.bands[i]
          : playing
            ? 0.28 + 0.16 * Math.sin(musicVizState.phase * 1.4 + i * 0.7)
            : 0.02;
        musicVizState.smoothBands[i] += (tgt - musicVizState.smoothBands[i]) * Math.min(1, dt * 9.0);
      }

      const speedMul = playing ? (0.85 + musicVizState.smoothRms * 1.4) : 0.22;
      musicVizState.phase += dt * 1.8 * speedMul;

      const targetRgb = musicVizState.accentRgb || _resolveAppAccentRgb();
      const targetSecRgb = musicVizState.accentSecRgb || targetRgb;
      const lerpAmt = Math.min(1, dt * 5.5);
      if (!musicVizState.curRgb) musicVizState.curRgb = [...targetRgb];
      if (!musicVizState.curSecRgb) musicVizState.curSecRgb = [...targetSecRgb];
      for (let c = 0; c < 3; c += 1) {
        musicVizState.curRgb[c] += (targetRgb[c] - musicVizState.curRgb[c]) * lerpAmt;
        musicVizState.curSecRgb[c] += (targetSecRgb[c] - musicVizState.curSecRgb[c]) * lerpAmt;
      }
      const rgb = musicVizState.curRgb.map((v) => Math.round(v));
      const rgbSec = musicVizState.curSecRgb.map((v) => Math.round(v));
      const strength = typeof musicVizState.accentStrength === 'number' ? musicVizState.accentStrength : 1;
      const isLight = document.documentElement && document.documentElement.getAttribute('data-theme') === 'light';
      const baseAlpha = (isLight ? 0.18 : 0.17) * (0.72 + 0.28 * strength);

      const layers = [
        { bandOffset: 0, baseY: 0.80, ampScale: 24, freq: 1.8, speed: 0.9, alpha: baseAlpha * 0.72 },
        { bandOffset: 4, baseY: 0.85, ampScale: 20, freq: 2.35, speed: -1.15, alpha: baseAlpha * 0.95 },
        { bandOffset: 7, baseY: 0.89, ampScale: 16, freq: 3.1, speed: 1.45, alpha: baseAlpha * 1.15 },
      ];

      for (let li = 0; li < layers.length; li += 1) {
        const L = layers[li];
        const layerRgb = li === 1 ? rgbSec : rgb;
        const eLow = musicVizState.smoothBands[L.bandOffset % 12];
        const eMid = musicVizState.smoothBands[(L.bandOffset + 2) % 12];
        const eHigh = musicVizState.smoothBands[(L.bandOffset + 4) % 12];
        const localAmp = L.ampScale * musicVizState.amp * (0.42 + eLow * 0.72 + eMid * 0.42);
        const y0 = h * L.baseY;

        ctx.beginPath();
        ctx.moveTo(0, h);
        const steps = 40;
        for (let i = 0; i <= steps; i += 1) {
          const u = i / steps;
          const x = u * w;
          const env = Math.sin(u * Math.PI); // taper softly at card edges
          const wave =
            Math.sin(u * Math.PI * L.freq + musicVizState.phase * L.speed + li * 1.6) * (0.65 + eMid * 0.4) +
            Math.sin(u * Math.PI * (L.freq * 1.9) - musicVizState.phase * (L.speed * 1.25)) * (0.35 + eHigh * 0.35);
          const y = y0 - wave * localAmp * (0.35 + 0.65 * env);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, y0 - localAmp, 0, h);
        grad.addColorStop(0, `rgba(${layerRgb[0]}, ${layerRgb[1]}, ${layerRgb[2]}, ${(L.alpha * 1.18).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${layerRgb[0]}, ${layerRgb[1]}, ${layerRgb[2]}, ${(L.alpha * 0.28).toFixed(3)})`);
        ctx.fillStyle = grad;
        ctx.fill();
      }

      if (musicIslandUi.open && (playing || musicVizState.amp > 0.06)) {
        const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(() => cb(Date.now()), 16);
        musicVizState.raf = raf(drawMusicWaveFrame);
      }
    }

    function startMusicWaveLoop() {
      if (musicVizState.raf) return;
      if (typeof isMotionReduced === 'function' && isMotionReduced()) return;
      musicVizState.lastFrameTs = 0;
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(() => cb(Date.now()), 16);
      musicVizState.raf = raf(drawMusicWaveFrame);
    }

    function stopMusicWaveLoop() {
      if (musicVizState.raf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(musicVizState.raf);
        else clearTimeout(musicVizState.raf);
        musicVizState.raf = 0;
      }
    }

    function syncMusicVisualizer() {
      if (!(typeof window !== 'undefined' && window.__miReady)) return;
      const m = state.music;
      const reduced = typeof isMotionReduced === 'function' && isMotionReduced();
      const shouldDraw = Boolean(musicIslandUi.open && !reduced && m && m.hasTrack);
      const wantLive = Boolean(
        shouldDraw &&
        m.isPlaying &&
        !m.demoMode &&
        (!state.appPrefs || state.appPrefs.musicRealtimeVisualizer !== false)
      );
      if (wantLive) connectMusicSpectrumStream();
      else disconnectMusicSpectrumStream();

      if (shouldDraw) startMusicWaveLoop();
      else stopMusicWaveLoop();
    }

    function syncMusicTicker() {
      if (!musicIslandUi._visBound && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        musicIslandUi._visBound = true;
        document.addEventListener('visibilitychange', () => syncMusicTicker());
      }
      const m = state.music;
      const isHidden = typeof document !== 'undefined' && Boolean(document.hidden);
      const wantTick = Boolean(m && m.hasTrack && m.isPlaying && !isHidden);
      const desiredMs = musicIslandUi.open ? 50 : 1000;
      if (wantTick && musicIslandUi.ticker && musicIslandUi.tickerMs !== desiredMs) {
        clearInterval(musicIslandUi.ticker);
        musicIslandUi.ticker = null;
        musicIslandUi.tickerMs = 0;
      }
      if (wantTick && !musicIslandUi.ticker) {
        musicIslandUi.tickerMs = desiredMs;
        musicIslandUi.ticker = desiredMs === 50
          ? setInterval(updateMusicProgressUi, 50)
          : setInterval(updateMusicProgressUi, 1000);
      } else if (!wantTick && musicIslandUi.ticker) {
        clearInterval(musicIslandUi.ticker);
        musicIslandUi.ticker = null;
        musicIslandUi.tickerMs = 0;
      }
      syncMusicVisualizer();
      syncKaraokeRaf();
    }

    function updateMusicLyricsSourceHint() {
      const el = document.getElementById('musicLyricsSourceHint');
      if (!el) return;
      const m = state.music;
      if (!m || !m.hasTrack) {
        el.textContent = '当前歌曲歌词来源：等待播放';
        return;
      }
      const map = {
        netease_local_yrc: '本地网易云缓存（逐字）',
        netease_local: '本地网易云缓存',
        netease_yrc: '网易云音乐（逐字）',
        netease: '网易云音乐',
        kugou_krc: '酷狗音乐（逐字）',
        kugou: '酷狗音乐',
        qq: 'QQ 音乐',
        lrclib: 'LRCLIB',
        appfunctions: '设备原生推送',
        demo: '演示曲库',
      };
      const src = String(m.lyricsSource || '').trim();
      const label = map[src] || (m.hasLyrics ? (src || '在线匹配') : '暂无匹配歌词');
      el.textContent = `当前歌曲歌词来源：${label}`;
    }

    function applyMusicState(nextState) {
      if (!nextState || typeof nextState !== 'object') return;
      const prev = state.music;
      const incomingPos = Math.max(0, Number(nextState.positionMs) || 0);
      const samePlaying = Boolean(
        prev
        && prev.trackKey
        && prev.trackKey === nextState.trackKey
        && prev.isPlaying
        && nextState.isPlaying
      );
      const sameTrack = Boolean(prev && prev.trackKey && prev.trackKey === nextState.trackKey);
      const holdSeek = sameTrack && (musicIslandUi.dragging || Date.now() < (musicIslandUi.seekHoldUntil || 0));
      if (!holdSeek) {
        if (samePlaying) {
          const curPos = getInterpolatedMusicPosMs();
          // Avoid micro-jitter snaps (<450ms) so karaoke sweep runs smoothly between SMTC polls
          if (Math.abs(incomingPos - curPos) >= 450) {
            musicIslandUi.basePosMs = incomingPos;
            musicIslandUi.baseTs = Date.now();
          }
        } else {
          musicIslandUi.basePosMs = incomingPos;
          musicIslandUi.baseTs = Date.now();
        }
      }
      state.music = nextState;
      updateMusicLyricsSourceHint();
      renderMusicIsland();
      syncMusicTicker();
      updateKaraokeWordSweep();
    }

    function renderMusicIsland() {
      const m = state.music;
      const wrap = document.getElementById('globalSearchWrap');
      const pill = document.getElementById('musicIslandPill');
      const panel = document.getElementById('musicIslandPanel');
      const hasTrack = Boolean(m && m.hasTrack);
      const lockedIdle = Boolean(m && m.selectedSerial && m.selectedSerial !== 'auto' && m.available);
      const visible = hasTrack || lockedIdle;
      if (wrap) wrap.classList.toggle('has-island', visible);
      if (!visible) {
        if (musicIslandUi.open) closeMusicIsland();
        applyMusicAccentColor();
        return;
      }
      if (pill) {
        pill.classList.toggle('playing', Boolean(hasTrack && m.isPlaying));
        pill.classList.toggle('open', Boolean(musicIslandUi.open));
        pill.setAttribute('aria-expanded', musicIslandUi.open ? 'true' : 'false');
      }
      if (panel) {
        panel.classList.toggle('playing', Boolean(hasTrack && m.isPlaying));
      }

      const coverSrc = hasTrack && m.coverUrl ? m.coverUrl : MUSIC_VINYL_FALLBACK_DATA_URI;
      const pillCover = document.getElementById('miPillCover');
      const coverEl = document.getElementById('miCover');
      const ambEl = document.getElementById('miAmbientBg');
      if (pillCover && pillCover.getAttribute('src') !== coverSrc) pillCover.setAttribute('src', coverSrc);
      if (coverEl && coverEl.getAttribute('src') !== coverSrc) {
        coverEl.onload = () => { applyMusicAccentColor(); };
        coverEl.setAttribute('src', coverSrc);
      }
      applyMusicAccentColor();
      if (ambEl) {
        const bgVal = hasTrack && m.coverUrl ? `url("${String(m.coverUrl).replace(/"/g, '\\"')}")` : 'none';
        if (ambEl.style.backgroundImage !== bgVal) ambEl.style.backgroundImage = bgVal;
      }

      const pillPlayBtn = document.getElementById('miPillPlayBtn');
      if (pillPlayBtn) {
        const iconKey = hasTrack && m.isPlaying ? 'pause' : 'play';
        if (pillPlayBtn.getAttribute('data-icon-key') !== iconKey) {
          pillPlayBtn.setAttribute('data-icon-key', iconKey);
          pillPlayBtn.innerHTML = iconKey === 'pause' ? MI_SVG_PAUSE : MI_SVG_PLAY;
        }
        pillPlayBtn.style.display = hasTrack ? '' : 'none';
      }

      const pillInner = document.getElementById('miPillTextInner') || document.getElementById('miPillText');
      if (pillInner && !hasTrack) {
        pillInner.textContent = `${m.deviceName || '当前设备'} · 未在播放`;
        syncMusicPillMarquee(true);
      }

      const titleTextEl = document.getElementById('miTitleText');
      const artistEl = document.getElementById('miArtist');
      const albumEl = document.getElementById('miAlbum');
      const appIconEl = document.getElementById('miAppIcon');
      const nextTitle = hasTrack ? (m.trackName || '未知曲目') : '未在播放';
      if (titleTextEl && titleTextEl.textContent !== nextTitle) {
        titleTextEl.textContent = nextTitle;
      }
      if (artistEl) {
        artistEl.textContent = hasTrack ? (m.artistName || '未知艺术家') : `${m.deviceName || '当前设备'} 当前无媒体播放`;
      }
      if (albumEl) {
        const albumName = hasTrack ? String(m.albumName || '').trim() : '';
        albumEl.textContent = albumName;
        albumEl.style.display = albumName ? '' : 'none';
      }
      if (appIconEl) {
        const iconUrl = hasTrack ? String(m.appIconUrl || '').trim() : '';
        if (iconUrl) {
          if (appIconEl.getAttribute('src') !== iconUrl) appIconEl.setAttribute('src', iconUrl);
          appIconEl.title = String(m.appName || m.packageName || '');
          appIconEl.style.display = '';
        } else {
          appIconEl.removeAttribute('src');
          appIconEl.style.display = 'none';
        }
      }
      renderMusicDeviceMenu();
      syncMusicTitleMarquee();

      const caps = m.capabilities || {};
      const playBtn = document.getElementById('miPlayBtn');
      const prevBtn = document.getElementById('miPrevBtn');
      const nextBtn = document.getElementById('miNextBtn');
      const favBtn = document.getElementById('miFavBtn');
      const loopBtn = document.getElementById('miLoopBtn');
      const bar = document.getElementById('miProgressBar');

      if (playBtn) {
        const playKey = m.isPlaying ? 'pause' : 'play';
        if (playBtn.getAttribute('data-icon-key') !== playKey) {
          playBtn.setAttribute('data-icon-key', playKey);
          playBtn.innerHTML = playKey === 'pause' ? MI_SVG_PAUSE : MI_SVG_PLAY;
        }
        playBtn.disabled = !hasTrack || caps.playPause === false;
      }
      if (prevBtn) prevBtn.disabled = !hasTrack || caps.skip === false;
      if (nextBtn) nextBtn.disabled = !hasTrack || caps.skip === false;
      if (favBtn) {
        favBtn.disabled = !hasTrack || caps.favorite === false;
        favBtn.classList.toggle('mi-fav-active', Boolean(m.isFavorite));
        const favKey = m.isFavorite ? 'filled' : 'outline';
        if (favBtn.getAttribute('data-icon-key') !== favKey) {
          favBtn.setAttribute('data-icon-key', favKey);
          favBtn.innerHTML = favKey === 'filled' ? MI_SVG_HEART_FILLED : MI_SVG_HEART_OUTLINE;
        }
        favBtn.title = caps.favorite === false ? '当前设备未启用 AppFunctions，暂不支持红心收藏' : (m.isFavorite ? '取消红心' : '红心收藏');
      }
      if (loopBtn) {
        loopBtn.disabled = !hasTrack || caps.loopMode === false;
        const lm = m.loopMode;
        const loopKey = lm === 2 ? 'one' : lm === 3 ? 'shuffle' : 'all';
        if (loopBtn.getAttribute('data-icon-key') !== loopKey) {
          loopBtn.setAttribute('data-icon-key', loopKey);
          loopBtn.innerHTML = lm === 2 ? MI_SVG_LOOP_ONE : lm === 3 ? MI_SVG_SHUFFLE : MI_SVG_LOOP_ALL;
        }
        loopBtn.classList.toggle('active-mode', lm === 2 || lm === 3);
        loopBtn.title = caps.loopMode === false
          ? '当前设备未启用 AppFunctions，暂不支持切换循环模式'
          : (m.loopModeLabel || '切换循环模式');
      }
      if (bar) {
        const canSeekNow = Boolean(hasTrack && caps.seek !== false && m.durationMs);
        bar.classList.toggle('disabled', !canSeekNow);
        if (typeof bar.setAttribute === 'function') {
          bar.setAttribute('tabindex', canSeekNow ? '0' : '-1');
        }
        bar.title = canSeekNow
          ? '拖动或点击调整播放进度（←/→ 快退/快进 5 秒）'
          : (hasTrack
              ? `当前播放器（${m.appName || '当前设备'}）未开放进度跳转接口，暂不支持外部拖动`
              : '');
      }

      const posMs = getInterpolatedMusicPosMs();
      if (musicIslandUi.lastTrackKey !== (m.trackKey || '')) {
        musicIslandUi.lastTrackKey = m.trackKey || '';
        musicIslandUi.activeLyricIdx = -1;
      }
      renderMusicLyrics(posMs);
      updateMusicProgressUi();
    }

    function openMusicIsland() {
      const panel = document.getElementById('musicIslandPanel');
      const backdrop = document.getElementById('musicIslandBackdrop');
      const pill = document.getElementById('musicIslandPill');
      const m = state.music;
      const canOpen = Boolean(m && (m.hasTrack || (m.selectedSerial && m.selectedSerial !== 'auto' && m.available)));
      if (!panel || !backdrop || !canOpen) return;
      if (globalSearchState && globalSearchState.open) closeGlobalSearch();
      musicIslandUi.open = true;
      panel.scrollTop = 0;
      const isStyle2 = getMusicLyricsStyle() === 'style2';
      panel.classList.toggle('style2-mode', isStyle2);
      backdrop.classList.toggle('style2-mode', isStyle2);
      if (isStyle2) syncMusicRnpLayout();
      panel.classList.add('open');
      backdrop.classList.add('open');
      if (pill) {
        pill.classList.add('open');
        pill.setAttribute('aria-expanded', 'true');
      }
      syncMusicTitleMarquee(true);
      applyMusicAccentColor();
      clearMusicStageLyrics({ immediate: true });
      const openPosMs = getInterpolatedMusicPosMs();
      if (isStyle2) {
        const s1 = document.getElementById('musicStageLyrics');
        if (s1) s1.classList.remove('open');
        syncMusicRnpLayout();
        renderMusicRnpLyrics(openPosMs, { instant: true, force: true });
      } else {
        const s2 = document.getElementById('musicRnpStage');
        if (s2) {
          s2.classList.remove('open');
          s2.setAttribute('aria-hidden', 'true');
        }
        renderMusicLyrics(openPosMs, { instant: true });
        syncMusicStageLayout();
        syncMusicStageLyrics(openPosMs, { force: true });
      }
      updateMusicProgressUi();
      syncMusicTicker();
    }

    function closeMusicIsland() {
      const panel = document.getElementById('musicIslandPanel');
      const backdrop = document.getElementById('musicIslandBackdrop');
      const pill = document.getElementById('musicIslandPill');
      musicIslandUi.open = false;
      musicIslandUi.dragging = false;
      const pBar = document.getElementById('miProgressBar');
      if (pBar) pBar.classList.remove('dragging');
      musicRnpUi.scrollingMode = false;
      _clearRnpScrollTimer();
      closeMusicDeviceMenu();
      disconnectMusicSpectrumStream();
      stopMusicWaveLoop();
      if (panel) panel.classList.remove('open');
      if (backdrop) backdrop.classList.remove('open');
      if (pill) {
        pill.classList.remove('open');
        pill.setAttribute('aria-expanded', 'false');
      }
      const s2 = document.getElementById('musicRnpStage');
      if (s2) {
        s2.classList.remove('open');
        s2.setAttribute('aria-hidden', 'true');
      }
      syncMusicStageLyrics(0);
      syncMusicTicker();
    }

    function toggleMusicIsland(ev) {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      if (musicIslandUi.open) closeMusicIsland();
      else openMusicIsland();
    }

    function toggleMusicLyricsExpanded() {
      const panel = document.getElementById('musicIslandPanel');
      const wrap = document.getElementById('miLyricsWrap');
      musicIslandUi.expandedLyrics = !musicIslandUi.expandedLyrics;
      musicIslandUi.userScrollUntil = 0;
      if (panel) panel.scrollTop = 0;
      if (!musicIslandUi.expandedLyrics && wrap) wrap.scrollTop = 0;
      renderMusicLyrics(getInterpolatedMusicPosMs(), { instant: true });
      syncMusicStageLayout();
      setTimeout(() => {
        if (panel) panel.scrollTop = 0;
        if (!musicIslandUi.expandedLyrics && wrap) wrap.scrollTop = 0;
        positionMusicLyrics(musicIslandUi.activeLyricIdx, { instant: true });
        syncMusicStageLayout();
      }, 360);
    }

    async function musicControl(action, extra = {}) {
      try {
        const body = {
          action,
          ...(extra || {}),
          serial: (extra && extra.serial) || (state.music && state.music.serial) || '',
        };
        const res = await api('/api/adb/music/control', 'POST', body);
        if (res && res.music) applyMusicState(res.music);
      } catch (err) {
        const msg = err && err.message ? err.message : '音乐控制失败';
        try { appendLog({ time: new Date().toISOString(), level: 'warn', tag: 'MUSIC', message: msg }); } catch (_) {}
        showToast(msg);
      }
    }

    async function seekMusicToMs(positionMs) {
      const m = state.music;
      if (!m || !m.capabilities || !m.capabilities.seek) return;
      const dur = Number(m.durationMs) || 0;
      const raw = Math.max(0, Math.round(Number(positionMs) || 0));
      const target = dur > 0 ? Math.min(dur, raw) : raw;
      musicIslandUi.basePosMs = target;
      musicIslandUi.baseTs = Date.now();
      musicIslandUi.seekHoldUntil = Date.now() + 900;
      updateMusicProgressUi();
      await musicControl('seekTo', { positionMs: target });
    }

    async function refreshMusicState() {
      try {
        const res = await api('/api/adb/music/refresh', 'POST', {});
        if (res && res.music) applyMusicState(res.music);
      } catch (err) {
        showToast(err && err.message ? err.message : '刷新音乐状态失败');
      }
    }

    function initMusicIsland() {
      if (typeof window !== 'undefined') window.__miReady = true;
      if (musicIslandUi.bound) return;
      musicIslandUi.bound = true;
      const bar = document.getElementById('miProgressBar');
      if (!bar || typeof bar.addEventListener !== 'function') return;
      const calcMsFromEvent = (ev) => {
        const m = state.music;
        const dur = (m && Number(m.durationMs)) || 0;
        if (!dur) return 0;
        const rect = bar.getBoundingClientRect();
        if (!rect.width) return 0;
        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        return Math.round(ratio * dur);
      };
      bar.addEventListener('pointerdown', (ev) => {
        if (ev.button !== undefined && ev.button !== 0) return;
        const m = state.music;
        if (!m || !m.hasTrack) return;
        if (!m.capabilities || !m.capabilities.seek || !m.durationMs) {
          showToast(`当前播放器（${m.appName || '当前设备'}）未开放进度跳转接口，暂不支持外部拖动`);
          return;
        }
        ev.preventDefault();
        musicIslandUi.dragging = true;
        musicIslandUi.dragMs = calcMsFromEvent(ev);
        bar.classList.add('dragging');
        if (typeof bar.setPointerCapture === 'function') {
          try { bar.setPointerCapture(ev.pointerId); } catch (_) {}
        }
        updateMusicProgressUi();
      });
      bar.addEventListener('keydown', (ev) => {
        const m = state.music;
        if (!m || !m.capabilities || !m.capabilities.seek || !m.durationMs) return;
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          seekMusicToMs(getInterpolatedMusicPosMs() - 5000);
        } else if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          seekMusicToMs(getInterpolatedMusicPosMs() + 5000);
        }
      });
      bar.addEventListener('pointermove', (ev) => {
        if (!musicIslandUi.dragging) return;
        musicIslandUi.dragMs = calcMsFromEvent(ev);
        updateMusicProgressUi();
      });
      const finishDrag = (ev) => {
        if (!musicIslandUi.dragging) return;
        const target = calcMsFromEvent(ev);
        musicIslandUi.dragging = false;
        bar.classList.remove('dragging');
        seekMusicToMs(target);
      };
      const cancelDrag = () => {
        if (!musicIslandUi.dragging) return;
        musicIslandUi.dragging = false;
        bar.classList.remove('dragging');
        updateMusicProgressUi();
      };
      bar.addEventListener('pointerup', finishDrag);
      bar.addEventListener('pointercancel', cancelDrag);
      const lyrWrap = document.getElementById('miLyricsWrap');
      if (lyrWrap && typeof lyrWrap.addEventListener === 'function') {
        const deferAutoScroll = () => {
          if (musicIslandUi.expandedLyrics) musicIslandUi.userScrollUntil = Date.now() + 3500;
        };
        lyrWrap.addEventListener('wheel', deferAutoScroll, { passive: true });
        lyrWrap.addEventListener('pointerdown', deferAutoScroll, { passive: true });
      }
      const panel = document.getElementById('musicIslandPanel');
      if (panel && typeof panel.addEventListener === 'function') {
        panel.addEventListener('click', (ev) => {
          const dw = document.getElementById('miDeviceWrap');
          if (dw && !dw.contains(ev.target)) closeMusicDeviceMenu();
        });
      }
      initMusicRnpWheel();
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('resize', () => {
          if (musicIslandUi.open) {
            if (getMusicLyricsStyle() === 'style2') {
              syncMusicRnpLayout();
              renderMusicRnpLyrics(getInterpolatedMusicPosMs(), { instant: true, force: true });
            } else {
              syncMusicStageLayout();
            }
          }
        });
      }
      if (panel && typeof ResizeObserver === 'function') {
        try {
          const ro = new ResizeObserver(() => {
            if (musicIslandUi.open) {
              if (getMusicLyricsStyle() === 'style2') {
                syncMusicRnpLayout();
              } else {
                syncMusicStageLayout();
              }
            }
          });
          ro.observe(panel);
        } catch (_) {}
      }
    }

    function initTouchGlow() {
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function' || typeof Element === 'undefined') return;
      if (typeof window !== 'undefined' && window.__vivoTouchGlowInit) return;
      if (typeof window !== 'undefined') window.__vivoTouchGlowInit = true;

      const TOUCH_GLOW_SELECTOR = [
        '.card', '.hero', '.tws-hero-card', '.notes-col', '.drawer-card', '.drop-zone',
        '.transfer-dock', '.browser-relay-card', '.gs-panel', '.mi-panel', '.modal',
        '.drawer-profile-pill', 'button.nav.drawer-settings-pill', '.mi-pill', '.tb-search-box', '.fm-tabs button', '.docs-tab', '.seg',
        '.relay-banner', '.service-warn-banner', '.player-bar', '.ui-select-menu', '.note-export-menu',
        '.info-cell', '.switch-row', '.device-item', '.feature-row', '.empty', '.qr-wrap', '.qr-box',
        '.step', '.km-stage', '.relay-cfg-card', '.relay-dev-pill', '.relay-hist-item', '.relay-call-banner',
        '.wallpaper-panel', '.typography-panel', '.accent-settings-panel', '.music-display-panel', '.tws-bat-card', '.tws-sublevel-box', '.tws-dev-row',
        '.tws-mc-row', '.fm-table-wrap', '.docs-table-wrap', '.update-box', '.note-item', '.note-card',
        '.note-fmt-bar', '.note-hdw-viewer', '.note-hdw-ocr', '.cal-week-wrap', '.cal-list-group',
        '.cal-list-row', '.cal-agenda-card', '.cal-recent-item', '.cal-year-card', '.rec-summary-panel',
        '.transfer-item', '.sidebar-cust-group', '.settings-cat-card', '#webExtActivePanel',
      ].join(', ');
      const TOPBAR_SELECTOR = '.topbar';

      let frame = 0;
      let pending = null;

      const prefersReducedMotion = () => (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );

      function collectTargets(startEl) {
        const hasWp = document.documentElement && document.documentElement.getAttribute('data-has-wallpaper') === '1';
        const selector = hasWp ? `${TOUCH_GLOW_SELECTOR}, ${TOPBAR_SELECTOR}` : TOUCH_GLOW_SELECTOR;
        const targets = [];
        let node = startEl;
        while (node instanceof Element) {
          const hit = node.closest(selector);
          if (!hit) break;
          if (!(hit.matches('.switch-row') && hit.closest('.relay-cfg-card'))) {
            targets.push(hit);
          }
          node = hit.parentElement;
        }
        return targets;
      }

      document.addEventListener('pointermove', (event) => {
        if (document.documentElement && typeof document.documentElement.getAttribute === 'function' && document.documentElement.getAttribute('data-touch-glow-off') === '1') return;
        if (prefersReducedMotion() || isMotionReduced()) return;
        const target = event.target;
        if (!(target instanceof Element)) return;
        const targets = collectTargets(target);
        if (!targets.length) return;
        pending = { targets, clientX: event.clientX, clientY: event.clientY };
        if (frame) return;
        const raf = (typeof requestAnimationFrame === 'function')
          ? requestAnimationFrame
          : (cb) => setTimeout(cb, 16);
        frame = raf(() => {
          frame = 0;
          const snap = pending;
          pending = null;
          if (!snap) return;
          // Batch geometry reads before CSS variable writes to avoid layout thrashing.
          const metrics = snap.targets.map((el) => {
            const rect = el.getBoundingClientRect();
            return {
              el,
              x: snap.clientX - rect.left,
              y: snap.clientY - rect.top + (el.scrollTop || 0),
            };
          });
          for (let i = 0; i < metrics.length; i += 1) {
            const m = metrics[i];
            m.el.style.setProperty('--glow-x', `${m.x}px`);
            m.el.style.setProperty('--glow-y', `${m.y}px`);
          }
        });
      }, { passive: true });
    }

    function syncMainScrollEdges() {
      if (typeof document === 'undefined') return;
      const main = document.querySelector('main.main');
      const wrap = document.getElementById('mainScrollWrap');
      if (!main || !wrap) return;
      const isCloud = main.classList.contains('cloud-svc-active');
      wrap.classList.toggle('is-cloud-svc', isCloud);
      if (isCloud) {
        wrap.classList.remove('has-scroll-top', 'has-scroll-bottom');
        return;
      }
      wrap.classList.toggle('has-scroll-top', main.scrollTop > 2);
      wrap.classList.toggle('has-scroll-bottom', main.scrollTop + main.clientHeight < main.scrollHeight - 2);
    }

    function initScrollEdgeFades() {
      if (typeof document === 'undefined' || typeof window === 'undefined') return;
      if (window.__vivoScrollEdgeInit) {
        syncMainScrollEdges();
        return;
      }
      window.__vivoScrollEdgeInit = true;

      const main = document.querySelector('main.main');
      let mainRaf = 0;
      const scheduleMainSync = () => {
        if (mainRaf) return;
        const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
        mainRaf = raf(() => {
          mainRaf = 0;
          syncMainScrollEdges();
        });
      };
      if (main) {
        main.addEventListener('scroll', scheduleMainSync, { passive: true });
      }
      syncMainScrollEdges();

      const innerSelector = '.notes-scroll, .cal-list-wrap, .gs-results, .log-box, .clip-history-modal-list, .fm-table-scroll, .docs-table-scroll';
      const syncInner = (el) => {
        if (!el || !el.classList) return;
        el.classList.toggle('has-scroll-top', el.scrollTop > 2);
        el.classList.toggle('has-scroll-bottom', el.scrollTop + el.clientHeight < el.scrollHeight - 2);
      };
      const innerEls = document.querySelectorAll(innerSelector);
      innerEls.forEach((el) => {
        let rafId = 0;
        el.addEventListener('scroll', () => {
          if (rafId) return;
          const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
          rafId = raf(() => {
            rafId = 0;
            syncInner(el);
          });
        }, { passive: true });
        syncInner(el);
      });

      if (typeof ResizeObserver === 'function') {
        try {
          const ro = new ResizeObserver((entries) => {
            let needMain = false;
            for (let i = 0; i < entries.length; i += 1) {
              const target = entries[i].target;
              if (target && target.matches && target.matches(innerSelector)) {
                syncInner(target);
              } else {
                needMain = true;
              }
            }
            if (needMain) scheduleMainSync();
          });
          if (main) ro.observe(main);
          document.querySelectorAll('.page').forEach((p) => ro.observe(p));
          innerEls.forEach((el) => ro.observe(el));
        } catch (_) {}
      }

      if (typeof MutationObserver === 'function' && innerEls.length) {
        innerEls.forEach((el) => {
          try {
            let mutRaf = 0;
            const mo = new MutationObserver(() => {
              if (mutRaf) return;
              const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
              mutRaf = raf(() => {
                mutRaf = 0;
                syncInner(el);
              });
            });
            mo.observe(el, { childList: true, subtree: true });
          } catch (_) {}
        });
      }
    }

    initGlobalSearch();
    initMusicIsland();
    initAnimatedSelects();
    initTouchGlow();
    initScrollEdgeFades();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', () => {
        syncDrawerNavIndicator({ instant: true });
        syncCalViewIndicator({ instant: true });
        syncNoteBookSlideIndicator({ instant: true });
        syncMainScrollEdges();
        if (globalSearchState && globalSearchState.open) syncGlobalSearchTabIndicator({ instant: true });
        if (typeof syncMusicPillMarquee === 'function') syncMusicPillMarquee(true);
        if (musicIslandUi && musicIslandUi.open) syncMusicTitleMarquee(true);
      });
    }
    syncDrawerNavIndicator({ instant: true });
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        document.documentElement.setAttribute('data-color-anim', '1');
      }));
    } else {
      document.documentElement.setAttribute('data-color-anim', '1');
    }
    boot();
