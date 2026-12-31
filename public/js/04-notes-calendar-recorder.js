    /* ===== 原子笔记连续互通 ===== */
    state.notes = {
      books: [],
      notes: [],
      stats: null,
      selectedBook: '__all__',
      selectedGuid: '',
      currentNote: null,
      loaded: false,
      relay: null,
      hdwZoom: 100,
      hdwData: null,
      savedSnapshot: null,
      editorMode: 'rich', // 'rich' | 'markdown'
      sortBy: localStorage.getItem('vivo_note_sort_by') === 'create' ? 'create' : 'update',
      sortOrder: localStorage.getItem('vivo_note_sort_order') === 'asc' ? 'asc' : 'desc',
      find: {
        open: false,
        query: '',
        replaceText: '',
        caseSensitive: false,
        activeIndex: -1,
        matches: [],
      },
    };

    const VNOTE_SYMBOL_SVGS = {
      angle: '<svg width="10" height="20" viewBox="0 0 12 29"><path d="M11.46,28.145 C11.4,28.145 11.35,28.135 11.31,28.115 L0.27,23.015 C0.09,22.915 0,22.775 0,22.595 L0,19.565 C0,19.365 0.09,19.225 0.27,19.145 L11.31,14.045 C11.43,13.985 11.53,13.985 11.61,14.045 C11.69,14.105 11.73,14.205 11.73,14.345 L11.73,17.615 C11.73,17.795 11.64,17.935 11.46,18.035 L4.26,20.975 C4.14,21.035 4.14,21.095 4.26,21.155 L11.46,24.125 C11.64,24.205 11.73,24.345 11.73,24.545 L11.73,27.815 C11.73,28.035 11.64,28.145 11.46,28.145 Z"/></svg>',
      slash: '<svg width="7" height="17" viewBox="0 0 8 21"><polygon transform="translate(-28,-3)" points="36 3 31.595 3 28 24 32.405 24"/></svg>',
      period: '<svg width="10" height="10" viewBox="0 0 12 12"><path transform="translate(0,-12)" d="M6,12 C9.314,12 12,14.686 12,18 C12,21.314 9.314,24 6,24 C2.686,24 0,21.314 0,18 C0,14.686 2.686,12 6,12 Z M6,15.333 C4.527,15.333 3.333,16.527 3.333,18 C3.333,19.473 4.527,20.667 6,20.667 C7.473,20.667 8.667,19.473 8.667,18 C8.667,16.527 7.473,15.333 6,15.333 Z"/></svg>',
      comma: '<svg width="9" height="15" viewBox="0 0 10 18"><path transform="translate(-4,-10)" d="M7.4375,28 C11.8125,24.859 14,21.971 14,18.024 L14,10 L4,10 L4,19.423 L9.3125,19.423 C8.609,21.655 7.307,22.798 4.703,24.761 L7.4375,28 Z"/></svg>',
      dot: '<svg width="12" height="12" viewBox="0 0 14 14"><path transform="translate(-3,-9)" d="M10,9 C13.866,9 17,12.134 17,16 C17,19.866 13.866,23 10,23 C6.134,23 3,19.866 3,16 C3,12.134 6.134,9 10,9 Z M10,13.2 C8.454,13.2 7.2,14.454 7.2,16 C7.2,17.546 8.454,18.8 10,18.8 C11.546,18.8 12.8,17.546 12.8,16 C12.8,14.454 11.546,13.2 10,13.2 Z"/></svg>',
      arrow: '<svg width="15" height="15" viewBox="0 0 24 24"><path d="M5,3 L19,17 L19,7 L22,7 L22,22 L7,22 L7,19 L17,19 L3,5 Z"/></svg>',
    };

    const VNOTE_FONT_SVGS = {
      border: '<svg width="12" height="14" viewBox="0 0 12 14"><path d="M0,12 L0,2 C0,0.9 0.9,0 2,0 L12,0 L12,3.5 L3.5,3.5 L3.5,12 Z"/></svg>',
      slash: '<svg width="8" height="18" viewBox="0 0 8 21"><polygon transform="translate(-28,-3)" points="36 3 31.595 3 28 24 32.405 24"/></svg>',
      angle: '<svg width="10" height="18" viewBox="0 0 12 29"><path d="M11.46,28.145 C11.4,28.145 11.35,28.135 11.31,28.115 L0.27,23.015 C0.09,22.915 0,22.775 0,22.595 L0,19.565 C0,19.365 0.09,19.225 0.27,19.145 L11.31,14.045 C11.43,13.985 11.53,13.985 11.61,14.045 C11.69,14.105 11.73,14.205 11.73,14.345 L11.73,17.615 C11.73,17.795 11.64,17.935 11.46,18.035 L4.26,20.975 C4.14,21.035 4.14,21.095 4.26,21.155 L11.46,24.125 C11.64,24.205 11.73,24.345 11.73,24.545 L11.73,27.815 C11.73,28.035 11.64,28.145 11.46,28.145 Z"/></svg>',
      quote: '<svg width="14" height="14" viewBox="0 0 20 18"><path d="M4,18 L0,18 L0,10 C0,4.5 3.6,0.9 8.5,0 L9.3,3.2 C6.4,3.8 4.6,5.8 4.4,9 L8,9 L8,18 L4,18 Z M15,18 L11,18 L11,10 C11,4.5 14.6,0.9 19.5,0 L20.3,3.2 C17.4,3.8 15.6,5.8 15.4,9 L19,9 L19,18 L15,18 Z"/></svg>',
    };

    function formatAudioDurationMs(ms) {
      const sec = Math.max(0, Math.round(Number(ms) / 1000));
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return `${m}:${String(s).padStart(2, '0')}`;
    }

    function formatAudioBytes(bytes) {
      const n = Number(bytes) || 0;
      if (n <= 0) return '';
      if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
      return `${Math.max(1, Math.round(n / 1024))} KB`;
    }

    function buildXxooDividerSvg() {
      const shapes = [];
      for (let i = 0; i < 16; i += 1) {
        const x = i * 32 + 8;
        if (i % 2 === 0) {
          shapes.push(`<circle cx="${x + 8}" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2.4"/>`);
        } else {
          shapes.push(`<path d="M${x + 2},5 L${x + 14},17 M${x + 14},5 L${x + 2},17" fill="none" stroke="var(--vn-main-black)" stroke-width="2.4" stroke-linecap="round"/>`);
        }
      }
      return `<svg viewBox="0 0 512 22" preserveAspectRatio="xMidYMid slice" style="width:100%;height:22px;">${shapes.join('')}</svg>`;
    }

    function buildSmileDividerHtml() {
      return `
        <div class="vn-div-smile-wrap">
          <span class="vn-div-smile-ring"></span>
          <svg class="vn-div-smile-arc" viewBox="0 0 600 34" preserveAspectRatio="none">
            <path d="M8,13 Q300,32 592,13" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/>
          </svg>
          <span class="vn-div-smile-ring"></span>
        </div>
      `;
    }

    function toggleNoteTodoItem(boxEl) {
      const item = boxEl && boxEl.closest('todo-item');
      if (!item) return;
      const isDone = item.getAttribute('done') === 'true';
      item.setAttribute('done', isDone ? 'false' : 'true');
      updateNoteDirtyIndicator();
    }

    const noteLightboxState = {
      mode: 'image', // 'image' | 'hdw'
      src: '',
      filename: '',
      actualScale: false,
      hdwPages: [],
      hdwIndex: 0,
      hdwTitle: '手写笔记',
      zoom: 100,
      maxZoom: 500,
      baseWidth: 760,
      renderedUrl: '',
    };

    function sanitizeNoteDownloadName(name, fallback = 'note-image') {
      const clean = String(name || '').trim().replace(/[\\/:*?"<>|]+/g, '_');
      return clean || fallback;
    }

    function triggerBlobDownload(blob, filename) {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }

    function loadNoteImageElement(src) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('图片加载失败'));
        img.src = src;
      });
    }

    async function compositeHdwPageToBlob(page, format = 'png') {
      if (!page) throw new Error('缺少手写页面数据');
      const urls = [];
      const bg = page.backgroundUrl || page.srcUrl || '';
      if (bg) urls.push(bg);
      if (Array.isArray(page.layerUrls)) {
        for (const lu of page.layerUrls) {
          if (lu && !urls.includes(lu)) urls.push(lu);
        }
      }
      if (!urls.length) throw new Error('该页面无可导出图层');
      const imgs = await Promise.all(urls.map((u) => loadNoteImageElement(u)));
      const w = Math.max(...imgs.map((im) => im.naturalWidth || im.width || 0), 1080);
      const h = Math.max(...imgs.map((im) => im.naturalHeight || im.height || 0), 1440);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      for (const im of imgs) {
        ctx.drawImage(im, 0, 0, w, h);
      }
      const mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
      return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('导出画布失败'));
        }, mime, 0.94);
      });
    }

    async function downloadHandwritingPages(format = 'png', pageIndex = null) {
      const hdw = state.notes.hdwData;
      const pages = (hdw && Array.isArray(hdw.pages)) ? hdw.pages : [];
      if (!pages.length) {
        showToast('当前没有可下载的手写页面');
        return;
      }
      const ext = format === 'jpg' ? 'jpg' : 'png';
      const baseName = sanitizeNoteDownloadName(hdw.title || '手写笔记', '手写笔记');
      const indices = pageIndex !== null && pageIndex !== undefined
        ? [Math.max(0, Math.min(pages.length - 1, Number(pageIndex) || 0))]
        : pages.map((_, idx) => idx);
      try {
        for (const idx of indices) {
          const blob = await compositeHdwPageToBlob(pages[idx], ext);
          const fileName = pages.length === 1 ? `${baseName}.${ext}` : `${baseName}-p${idx + 1}.${ext}`;
          triggerBlobDownload(blob, fileName);
          if (indices.length > 1) {
            await new Promise((r) => setTimeout(r, 120));
          }
        }
        showToast(`已导出 ${indices.length} 页手写笔记 (${ext.toUpperCase()})`, '', null, 'success');
      } catch (err) {
        showToast(`导出手写笔记失败: ${err.message}`);
      }
    }

    async function downloadNoteImage(src, filename = '') {
      if (!src) return;
      try {
        const res = await fetch(src);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        let ext = '';
        if (blob.type === 'image/png') ext = '.png';
        else if (blob.type === 'image/jpeg') ext = '.jpg';
        else if (blob.type === 'image/webp') ext = '.webp';
        else if (blob.type === 'image/gif') ext = '.gif';
        let name = sanitizeNoteDownloadName(filename || 'note-image', 'note-image');
        if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(name)) {
          name += ext || '.png';
        }
        triggerBlobDownload(blob, name);
      } catch (err) {
        showToast(`下载图片失败: ${err.message}`);
      }
    }

    function openNoteImageLightbox(src, filename = '') {
      if (!src) return;
      const modal = document.getElementById('noteMediaLightbox');
      const img = document.getElementById('noteLightboxImg');
      const stage = document.getElementById('noteLightboxStage');
      if (!modal || !img || !stage) return;
      if (noteLightboxState.renderedUrl) {
        URL.revokeObjectURL(noteLightboxState.renderedUrl);
        noteLightboxState.renderedUrl = '';
      }
      noteLightboxState.mode = 'image';
      noteLightboxState.src = src;
      noteLightboxState.filename = filename || '笔记图片';
      noteLightboxState.actualScale = false;

      document.getElementById('noteLightboxTitle').textContent = noteLightboxState.filename;
      document.getElementById('noteLightboxPageControls').style.display = 'none';
      document.getElementById('noteLightboxHdwZoomControls').style.display = 'none';
      document.getElementById('noteLightboxImgToggleBtn').style.display = 'inline-block';
      document.getElementById('noteLightboxDownloadImgBtn').style.display = 'inline-block';
      document.getElementById('noteLightboxDownloadPngBtn').style.display = 'none';
      document.getElementById('noteLightboxDownloadJpgBtn').style.display = 'none';

      stage.classList.add('fit-mode');
      img.className = 'note-lightbox-img fit';
      img.style.width = '';
      img.src = src;
      img.onclick = () => toggleNoteLightboxImageScale();
      modal.classList.add('open');
    }

    function toggleNoteLightboxImageScale() {
      if (noteLightboxState.mode !== 'image') return;
      const img = document.getElementById('noteLightboxImg');
      const stage = document.getElementById('noteLightboxStage');
      if (!img || !stage) return;
      noteLightboxState.actualScale = !noteLightboxState.actualScale;
      if (noteLightboxState.actualScale) {
        stage.classList.remove('fit-mode');
        img.className = 'note-lightbox-img actual';
      } else {
        stage.classList.add('fit-mode');
        img.className = 'note-lightbox-img fit';
      }
    }

    function setNoteLightboxHdwZoom(val) {
      if (noteLightboxState.mode !== 'hdw') return;
      const maxZoom = noteLightboxState.maxZoom || 500;
      const pct = Math.max(50, Math.min(maxZoom, Number(val) || 100));
      noteLightboxState.zoom = pct;
      const slider = document.getElementById('noteLightboxZoomSlider');
      const lbl = document.getElementById('noteLightboxZoomLabel');
      const img = document.getElementById('noteLightboxImg');
      const stage = document.getElementById('noteLightboxStage');
      if (slider) {
        slider.max = String(maxZoom);
        slider.value = String(pct);
      }
      if (lbl) lbl.textContent = `${pct}%`;
      if (stage) stage.classList.toggle('fit-mode', pct <= 100);
      if (img) {
        img.className = 'note-lightbox-img';
        const base = noteLightboxState.baseWidth || 760;
        img.style.width = `${Math.round((base * pct) / 100)}px`;
        img.style.maxWidth = 'none';
        img.style.maxHeight = 'none';
      }
    }

    async function renderHdwLightboxPage() {
      const pages = noteLightboxState.hdwPages || [];
      if (!pages.length) return;
      const idx = Math.max(0, Math.min(pages.length - 1, noteLightboxState.hdwIndex || 0));
      noteLightboxState.hdwIndex = idx;
      document.getElementById('noteLightboxTitle').textContent = `${noteLightboxState.hdwTitle || '手写笔记'} · 第 ${idx + 1}/${pages.length} 页`;
      document.getElementById('noteLightboxPageLabel').textContent = `${idx + 1} / ${pages.length}`;
      document.getElementById('noteLightboxPageControls').style.display = pages.length > 1 ? 'flex' : 'none';
      try {
        const blob = await compositeHdwPageToBlob(pages[idx], 'png');
        if (noteLightboxState.renderedUrl) URL.revokeObjectURL(noteLightboxState.renderedUrl);
        const objUrl = URL.createObjectURL(blob);
        noteLightboxState.renderedUrl = objUrl;
        const img = document.getElementById('noteLightboxImg');
        if (img) {
          img.onload = () => {
            const natW = img.naturalWidth || 1080;
            noteLightboxState.baseWidth = Math.min(900, Math.max(640, Math.round(natW * 0.55)));
            setNoteLightboxHdwZoom(noteLightboxState.zoom || 150);
          };
          img.src = objUrl;
        }
      } catch (err) {
        showToast(`手写页面渲染失败: ${err.message}`);
      }
    }

    async function openHdwPageLightbox(pageIndex = 0) {
      const hdw = state.notes.hdwData;
      const pages = (hdw && Array.isArray(hdw.pages)) ? hdw.pages : [];
      if (!pages.length) return;
      const modal = document.getElementById('noteMediaLightbox');
      const img = document.getElementById('noteLightboxImg');
      if (!modal || !img) return;
      const isStandalone = document.body.classList.contains('note-standalone');
      noteLightboxState.mode = 'hdw';
      noteLightboxState.hdwPages = pages;
      noteLightboxState.hdwIndex = Math.max(0, Math.min(pages.length - 1, Number(pageIndex) || 0));
      noteLightboxState.hdwTitle = hdw.title || '手写笔记';
      noteLightboxState.maxZoom = isStandalone ? 500 : 250;
      noteLightboxState.zoom = isStandalone ? Math.max(150, state.notes.hdwZoom || 150) : Math.min(250, Math.max(130, state.notes.hdwZoom || 130));

      document.getElementById('noteLightboxHdwZoomControls').style.display = 'flex';
      document.getElementById('noteLightboxImgToggleBtn').style.display = 'none';
      document.getElementById('noteLightboxDownloadImgBtn').style.display = 'none';
      document.getElementById('noteLightboxDownloadPngBtn').style.display = 'inline-block';
      document.getElementById('noteLightboxDownloadJpgBtn').style.display = 'inline-block';
      img.onclick = null;

      modal.classList.add('open');
      await renderHdwLightboxPage();
    }

    function stepHdwLightboxPage(delta) {
      if (noteLightboxState.mode !== 'hdw' || !noteLightboxState.hdwPages.length) return;
      const len = noteLightboxState.hdwPages.length;
      noteLightboxState.hdwIndex = (noteLightboxState.hdwIndex + delta + len) % len;
      renderHdwLightboxPage();
    }

    function downloadCurrentLightboxImage() {
      downloadNoteImage(noteLightboxState.src, noteLightboxState.filename);
    }

    function downloadCurrentLightboxHdw(format) {
      downloadHandwritingPages(format, noteLightboxState.hdwIndex);
    }

    function closeNoteLightbox() {
      const modal = document.getElementById('noteMediaLightbox');
      if (modal) modal.classList.remove('open');
      if (noteLightboxState.renderedUrl) {
        URL.revokeObjectURL(noteLightboxState.renderedUrl);
        noteLightboxState.renderedUrl = '';
      }
      const img = document.getElementById('noteLightboxImg');
      if (img) {
        img.src = '';
        img.style.width = '';
        img.onclick = null;
      }
    }

    function sanitizeNoteDomTree(rootEl) {
      if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
      const blockedTags = 'script,iframe,object,embed,svg,math,style,link,meta,base,form,input,button,textarea,select,template';
      rootEl.querySelectorAll(blockedTags).forEach((el) => el.remove());
      rootEl.querySelectorAll('*').forEach((el) => {
        for (const attr of Array.from(el.attributes || [])) {
          const name = String(attr.name || '').toLowerCase();
          const val = String(attr.value || '').trim();
          if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
            el.removeAttribute(attr.name);
            continue;
          }
          if ((name === 'href' || name === 'src' || name === 'xlink:href') && /^\s*(javascript|vbscript|data\s*:\s*text\/html)/i.test(val)) {
            el.removeAttribute(attr.name);
          }
        }
      });
    }

    function hydrateNoteHtmlForEditor(rawHtml, noteGuid = '', opts = {}) {
      const scaleInlineFontSize = !opts || opts.scaleInlineFontSize !== false;
      const holder = document.createElement('div');
      const raw = String(rawHtml || '');
      if (!raw.trim()) {
        return '<p style="text-align:left;"><br class="vnote-empty-br" data-vnote-helper="1"></p>';
      }
      if (!/<[a-z][\s\S]*>/i.test(raw)) {
        holder.innerHTML = raw
          .split(/\r?\n/)
          .map((line) => `<p style="text-align:left;"><span style="font-size:16px;">${line ? escapeHtml(line) : '<br class="vnote-empty-br" data-vnote-helper="1">'}</span></p>`)
          .join('');
      } else if (typeof DOMParser === 'function') {
        const parsed = new DOMParser().parseFromString(raw, 'text/html');
        sanitizeNoteDomTree(parsed.body);
        while (parsed.body.firstChild) {
          holder.appendChild(parsed.body.firstChild);
        }
      } else {
        holder.innerHTML = raw;
        sanitizeNoteDomTree(holder);
      }

      // 1) Color attributes with explicit hex/rgba values
      holder.querySelectorAll('[vcolor]').forEach((el) => {
        const vc = String(el.getAttribute('vcolor') || '').trim();
        if (/^(#|rgb)/i.test(vc)) {
          const tag = el.tagName.toLowerCase();
          if (tag === 'vnote-mark') {
            el.style.setProperty('--vn-bg', vc);
          } else if (tag === 'vnote-underline') {
            el.style.setProperty('--vn-ul', vc);
          } else {
            el.classList.add('has-vn-fg');
            el.style.setProperty('--vn-fg', vc);
          }
        }
      });

      // 2) Hydrate <vnote-font> delimiters (border / slash / angle / quote)
      holder.querySelectorAll('vnote-font').forEach((vf) => {
        const type = String(vf.getAttribute('type') || 'border').toLowerCase();
        const pos = String(vf.getAttribute('position') || '0');
        vf.setAttribute('contenteditable', 'false');
        vf.setAttribute('data-vnote-hydrated', '1');
        const svg = VNOTE_FONT_SVGS[type] || VNOTE_FONT_SVGS.border;
        vf.innerHTML = pos === '1' ? `<span class="vn-font-flip">${svg}</span>` : svg;
      });

      // 3) Hydrate <vnote-symbol> with independent per-type counters and lowercase a, b, c...
      const symCounters = { angle: 0, slash: 0, period: 0, frame: 0 };
      holder.querySelectorAll('vnote-symbol').forEach((sym) => {
        const type = String(sym.getAttribute('type') || 'frame').toLowerCase();
        sym.setAttribute('contenteditable', 'false');
        sym.setAttribute('data-vnote-hydrated', '1');
        if (type === 'angle' || type === 'slash') {
          symCounters[type] = (symCounters[type] || 0) + 1;
          const letter = String.fromCharCode(97 + ((symCounters[type] - 1) % 26));
          if (type === 'angle') {
            sym.innerHTML = `${VNOTE_SYMBOL_SVGS.angle}<span class="vn-sym-text">${letter}</span><span class="vn-sym-flip">${VNOTE_SYMBOL_SVGS.angle}</span>`;
          } else {
            sym.innerHTML = `${VNOTE_SYMBOL_SVGS.slash}<span class="vn-sym-text">${letter}</span>${VNOTE_SYMBOL_SVGS.slash}`;
          }
        } else if (type === 'frame' || type === 'period') {
          symCounters[type] = (symCounters[type] || 0) + 1;
          const numStr = String(symCounters[type]).padStart(2, '0');
          if (type === 'frame') {
            sym.innerHTML = `<span class="vn-sym-frame">${numStr}</span>`;
          } else {
            sym.innerHTML = `<span class="vn-sym-period">${numStr}${VNOTE_SYMBOL_SVGS.period}</span>`;
          }
        } else if (type === 'solid') {
          sym.innerHTML = '<span class="vn-sym-dot-solid"></span>';
        } else {
          sym.innerHTML = VNOTE_SYMBOL_SVGS[type] || VNOTE_SYMBOL_SVGS.dot;
        }
      });

      // 4) Hydrate <vnote-divider>
      holder.querySelectorAll('vnote-divider').forEach((div) => {
        const type = String(div.getAttribute('type') || 'line').toLowerCase();
        const rawText = div.getAttribute('text');
        const label = rawText && rawText !== 'null' ? rawText : '';
        div.setAttribute('contenteditable', 'false');
        div.setAttribute('data-vnote-hydrated', '1');
        if (type === 'xxoo' && !label) {
          div.innerHTML = `<div class="vn-div-svg">${buildXxooDividerSvg()}</div>`;
        } else if (type === 'smile' && !label) {
          div.innerHTML = buildSmileDividerHtml();
        } else if (label) {
          div.innerHTML = `<span class="vn-div-line"></span><span class="vn-div-text">${escapeHtml(label)}</span><span class="vn-div-line"></span>`;
        } else {
          div.innerHTML = '<span class="vn-div-line"></span>';
        }
      });

      // 4) Hydrate <todo-item>
      holder.querySelectorAll('todo-item').forEach((todo) => {
        if (!todo.querySelector('.vnote-todo-box')) {
          const box = document.createElement('span');
          box.className = 'vnote-todo-box';
          box.setAttribute('contenteditable', 'false');
          box.setAttribute('data-vnote-helper', '1');
          box.setAttribute('onclick', 'toggleNoteTodoItem(this)');
          todo.insertBefore(box, todo.firstChild);
        }
      });

      // 5) Hydrate <vnote-image>
      holder.querySelectorAll('vnote-image').forEach((imgTag) => {
        let resGuid = String(imgTag.getAttribute('guid') || '').trim();
        const filename = String(imgTag.getAttribute('filename') || '').trim();
        if (!resGuid && filename) {
          const m = filename.match(/guid\(([^)]+)\)/i);
          if (m && m[1]) resGuid = m[1];
        }
        const imgType = String(imgTag.getAttribute('type') || '').toLowerCase();
        imgTag.setAttribute('contenteditable', 'false');
        imgTag.setAttribute('data-vnote-hydrated', '1');
        const qs = new URLSearchParams({
          noteGuid: String(noteGuid || ''),
          guid: resGuid,
          name: filename,
        }).toString();
        const src = `/api/notes/cloud-resource?${qs}`;
        imgTag.innerHTML = '';
        const wrap = document.createElement('div');
        wrap.className = 'vnote-img-wrap';
        wrap.setAttribute('data-vnote-helper', '1');
        const imgEl = document.createElement('img');
        imgEl.className = 'vnote-img-preview';
        imgEl.src = src;
        imgEl.alt = filename || '笔记图片';
        imgEl.loading = 'lazy';
        imgEl.setAttribute('data-note-img-src', src);
        imgEl.setAttribute('data-note-img-name', filename || resGuid || 'note-image');
        imgEl.setAttribute('onerror', "this.parentElement.innerHTML='<div class=\"vnote-img-fallback\">🖼 无法加载云端图片</div>'");
        wrap.appendChild(imgEl);
        const actBar = document.createElement('div');
        actBar.className = 'vnote-img-actions';
        actBar.setAttribute('data-vnote-helper', '1');
        actBar.setAttribute('contenteditable', 'false');
        actBar.innerHTML = `<button type="button" data-img-act="zoom" data-note-img-src="${escapeHtml(src)}" data-note-img-name="${escapeHtml(filename || resGuid || 'note-image')}">🔍 放大</button><button type="button" data-img-act="download" data-note-img-src="${escapeHtml(src)}" data-note-img-name="${escapeHtml(filename || resGuid || 'note-image')}">⬇ 下载</button>`;
        wrap.appendChild(actBar);
        if (imgType === 'tuya') {
          const badge = document.createElement('span');
          badge.className = 'vnote-img-badge';
          badge.textContent = '🎨 涂鸦';
          wrap.appendChild(badge);
        }
        imgTag.appendChild(wrap);
      });

      // 6) Hydrate <vnote-audio2>, <vnote-audio>, <vnote-doc>, <vnote-share>
      holder.querySelectorAll('vnote-audio2').forEach((aud) => {
        let resGuid = String(aud.getAttribute('guid') || '').trim();
        const filename = String(aud.getAttribute('filename') || '').trim();
        if (!resGuid && filename) {
          const m = filename.match(/guid\(([^)]+)\)/i);
          if (m && m[1]) resGuid = m[1];
        }
        const trackName = String(aud.getAttribute('name') || filename || '音频附件');
        const dur = aud.getAttribute('duration') ? formatAudioDurationMs(aud.getAttribute('duration')) : '';
        const sz = aud.getAttribute('size') ? formatAudioBytes(aud.getAttribute('size')) : '';
        const fmt = String(aud.getAttribute('type') || '').toUpperCase();
        const metaStr = [dur, sz, fmt].filter(Boolean).join(' · ');
        const qs = new URLSearchParams({
          noteGuid: String(noteGuid || ''),
          guid: resGuid,
          name: filename,
        }).toString();
        const src = `/api/notes/cloud-resource?${qs}`;
        aud.setAttribute('contenteditable', 'false');
        aud.setAttribute('data-vnote-hydrated', '1');
        aud.innerHTML = `
          <div class="vnote-audio-card" data-vnote-helper="1">
            <div class="vnote-audio-head">
              <span class="vnote-audio-title">🎵 ${escapeHtml(trackName)}</span>
              ${metaStr ? `<span class="vnote-audio-meta">${escapeHtml(metaStr)}</span>` : ''}
            </div>
            <audio controls preload="metadata" src="${escapeHtml(src)}"></audio>
          </div>
        `;
      });
      holder.querySelectorAll('vnote-audio').forEach((el) => {
        el.setAttribute('contenteditable', 'false');
        el.setAttribute('data-vnote-hydrated', '1');
        el.textContent = `🎙 语音片段 ${el.getAttribute('filename') || ''}`.trim();
      });
      holder.querySelectorAll('vnote-doc').forEach((el) => {
        el.setAttribute('contenteditable', 'false');
        el.setAttribute('data-vnote-hydrated', '1');
        el.textContent = `📄 文档附件 ${el.getAttribute('filename') || ''}`.trim();
      });
      holder.querySelectorAll('vnote-share').forEach((el) => {
        el.setAttribute('contenteditable', 'false');
        el.setAttribute('data-vnote-hydrated', '1');
        if (!el.textContent.trim()) el.textContent = '🔗 原子阅读分享';
      });

      // 6b) Hydrate <vnote-heading> & <vnote-table>
      holder.querySelectorAll('vnote-heading').forEach((vh) => {
        const lvl = Math.max(1, Math.min(6, Number(vh.getAttribute('level') || vh.getAttribute('type') || 1) || 1));
        vh.setAttribute('level', String(lvl));
      });
      holder.querySelectorAll('vnote-table').forEach((vt) => {
        vt.querySelectorAll('table-tr').forEach((tr) => {
          if (!tr.style.display) tr.style.display = 'table-row';
        });
        vt.querySelectorAll('table-td').forEach((td) => {
          if (!td.style.display) td.style.display = 'table-cell';
        });
      });

      // 7) Ensure empty paragraphs keep visible line height in browser
      holder.querySelectorAll('p, div').forEach((block) => {
        if (block.closest('[data-vnote-hydrated="1"]') || block.getAttribute('data-vnote-helper') === '1') return;
        const hasMedia = block.querySelector('img, vnote-image, vnote-divider, vnote-symbol, vnote-font, vnote-todo, vnote-layout, vnote-audio, vnote-audio2, vnote-doc, br');
        if (!hasMedia && !block.textContent.replace(/\u200B/g, '')) {
          const target = block.querySelector('span') || block;
          const br = document.createElement('br');
          br.className = 'vnote-empty-br';
          br.setAttribute('data-vnote-helper', '1');
          target.appendChild(br);
        }
      });

      // 8) Always ensure trailing editable line if note ends with a media / non-editable block
      const lastEl = holder.lastElementChild;
      if (!lastEl || isNonEditableNoteMediaBlock(lastEl)) {
        holder.appendChild(createNoteEmptyParagraph(true));
      }

      // 9) Scale OriginOS inline px font-sizes relative to --note-font-size for display only
      if (scaleInlineFontSize) {
        holder.querySelectorAll('[style]').forEach((el) => {
          if (el.closest('[data-vnote-hydrated="1"]') || el.getAttribute('data-vnote-helper') === '1') return;
          const origFs = el.style && el.style.fontSize ? String(el.style.fontSize).trim() : '';
          if (!origFs) return;
          const m = origFs.match(/^([0-9]+(?:\.[0-9]+)?)px$/i);
          if (!m) return;
          const px = Number(m[1]);
          if (!Number.isFinite(px) || px <= 0) return;
          el.setAttribute('data-vnote-orig-fs', origFs);
          if (Math.abs(px - 15) < 0.1 || Math.abs(px - 16) < 0.1) {
            el.style.fontSize = 'var(--note-font-size, 15px)';
          } else {
            const ratio = Number((px / 16).toFixed(4));
            el.style.fontSize = `calc(var(--note-font-size, 15px) * ${ratio})`;
          }
        });
      }

      return holder.innerHTML;
    }

    function isNonEditableNoteMediaBlock(el) {
      if (!el || el.nodeType !== 1) return false;
      const tag = el.tagName.toLowerCase();
      if (tag === 'vnote-image' || tag === 'vnote-audio2' || tag === 'vnote-audio' || tag === 'vnote-divider' || tag === 'vnote-layout' || tag === 'vnote-doc' || tag === 'vnote-share') {
        return true;
      }
      if (el.getAttribute('contenteditable') === 'false') return true;
      if (el.querySelector && el.querySelector('img, video, vnote-image, vnote-audio2, vnote-divider, vnote-layout')) {
        return true;
      }
      return false;
    }

    function createNoteEmptyParagraph(isTrailingPad = false) {
      const p = document.createElement('p');
      p.setAttribute('style', 'text-align:left;');
      if (isTrailingPad) p.setAttribute('data-vnote-trailing-pad', '1');
      const br = document.createElement('br');
      br.className = 'vnote-empty-br';
      br.setAttribute('data-vnote-helper', '1');
      p.appendChild(br);
      return p;
    }

    function ensureNoteTrailingEditableParagraph(editorEl, forceNew = false) {
      if (!editorEl) return null;
      const last = editorEl.lastElementChild;
      if (!forceNew && last && last.tagName && last.tagName.toLowerCase() === 'p' && !isNonEditableNoteMediaBlock(last)) {
        return last;
      }
      const p = createNoteEmptyParagraph(false);
      editorEl.appendChild(p);
      return p;
    }

    function placeCaretInNoteParagraph(editorEl, pEl, atEnd = false) {
      if (!editorEl || !pEl) return;
      if (editorEl.getAttribute('contenteditable') === 'false') return;
      editorEl.focus();
      try {
        const sel = window.getSelection();
        if (!sel) return;
        const range = document.createRange();
        if (!atEnd || !pEl.textContent) {
          range.setStart(pEl, 0);
          range.collapse(true);
        } else {
          range.selectNodeContents(pEl);
          range.collapse(false);
        }
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (_) {}
    }

    function placeCaretRightAfterNode(editorEl, node) {
      if (!editorEl || !node || !node.parentNode) return;
      if (editorEl.getAttribute('contenteditable') === 'false') return;
      editorEl.focus();
      try {
        const parent = node.parentNode;
        const idx = Array.prototype.indexOf.call(parent.childNodes, node);
        if (idx < 0) return;
        const sel = window.getSelection();
        if (!sel) return;
        const range = document.createRange();
        range.setStart(parent, idx + 1);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (_) {}
    }

    function serializeEditorHtmlToVnote(editorEl) {
      if (!editorEl) return '';
      const clone = editorEl.cloneNode(true);

      clone.querySelectorAll('[data-vnote-trailing-pad="1"]').forEach((el) => {
        const hasText = el.textContent.replace(/[\u200B\s]/g, '').length > 0;
        const hasMedia = Boolean(el.querySelector('img, video, vnote-image, vnote-font, vnote-symbol, vnote-divider, vnote-todo, vnote-layout, vnote-audio, vnote-audio2, vnote-doc, vnote-share'));
        if (!hasText && !hasMedia) el.remove();
        else el.removeAttribute('data-vnote-trailing-pad');
      });

      clone.querySelectorAll('[data-vnote-helper="1"], .vnote-empty-br').forEach((el) => el.remove());

      // Unwrap transient find-and-replace highlights before serializing
      clone.querySelectorAll('mark[data-vnote-find="1"]').forEach((mark) => {
        const parent = mark.parentNode;
        if (!parent) return;
        while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
        parent.removeChild(mark);
        if (typeof parent.normalize === 'function') parent.normalize();
      });

      // Restore original inline font sizes before serializing back to cloud HTML
      clone.querySelectorAll('[data-vnote-orig-fs]').forEach((el) => {
        const origFs = el.getAttribute('data-vnote-orig-fs');
        el.removeAttribute('data-vnote-orig-fs');
        if (origFs) el.style.fontSize = origFs;
        else el.style.removeProperty('font-size');
        if (!el.getAttribute('style')) el.removeAttribute('style');
      });

      clone.querySelectorAll('vnote-font, vnote-symbol, vnote-divider, vnote-image, vnote-audio, vnote-audio2, vnote-doc').forEach((el) => {
        el.removeAttribute('contenteditable');
        el.removeAttribute('data-vnote-hydrated');
        el.innerHTML = '';
      });
      clone.querySelectorAll('vnote-share').forEach((el) => {
        el.removeAttribute('contenteditable');
        el.removeAttribute('data-vnote-hydrated');
      });

      clone.querySelectorAll('[vcolor]').forEach((el) => {
        el.classList.remove('has-vn-fg');
        el.style.removeProperty('--vn-fg');
        el.style.removeProperty('--vn-bg');
        el.style.removeProperty('--vn-ul');
        if (!el.getAttribute('style')) el.removeAttribute('style');
      });

      // Normalize Chromium <div> lines into OriginOS <p style="text-align:left;">
      const blocks = Array.from(clone.childNodes);
      const outParts = [];
      let inlineBuf = [];
      const flushInline = () => {
        if (!inlineBuf.length) return;
        const tmp = document.createElement('div');
        inlineBuf.forEach((n) => tmp.appendChild(n));
        const inner = tmp.innerHTML.trim();
        inlineBuf = [];
        if (inner === '<br>' || inner === '<br/>') {
          outParts.push('<p style="text-align:left;"><span style="font-size:16px;"></span></p>');
        } else if (inner) {
          outParts.push(`<p style="text-align:left;"><span style="font-size:16px;">${inner}</span></p>`);
        }
      };

      for (const node of blocks) {
        if (node.nodeType === Node.TEXT_NODE) {
          if (node.textContent) inlineBuf.push(node.cloneNode(true));
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const tag = node.tagName.toLowerCase();
          if (tag === 'br') {
            flushInline();
          } else if (tag === 'div') {
            flushInline();
            const p = document.createElement('p');
            p.setAttribute('style', node.getAttribute('style') || 'text-align:left;');
            p.innerHTML = node.innerHTML.replace(/^<br\s*\/?>$/i, '') || '<span style="font-size:16px;"></span>';
            outParts.push(p.outerHTML);
          } else if (/^(p|vnote-todo|vnote-divider|vnote-image|vnote-layout|vnote-audio2|vnote-share|vnote-table|vnote-heading|ul|ol|blockquote|pre|table|hr|h[1-6])$/.test(tag)) {
            flushInline();
            if (tag === 'p' && !node.getAttribute('style')) node.setAttribute('style', 'text-align:left;');
            if (tag === 'p' && !node.innerHTML.trim()) node.innerHTML = '<span style="font-size:16px;"></span>';
            outParts.push(node.outerHTML);
          } else {
            inlineBuf.push(node.cloneNode(true));
          }
        }
      }
      flushInline();
      return outParts.join('');
    }

    function isSafeNoteUrl(rawUrl, allowDataImage = false) {
      const u = String(rawUrl || '').trim();
      if (!u) return false;
      if (u.startsWith('/') || u.startsWith('./') || u.startsWith('../') || u.startsWith('#')) return true;
      if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u)) return true;
      if (allowDataImage && /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,/i.test(u)) return true;
      if (/^(javascript|vbscript|data):/i.test(u)) return false;
      return false;
    }

    function renderNoteMdInline(text) {
      const tokens = [];
      const stash = (html) => {
        const key = `\u0000NMD${tokens.length}\u0000`;
        tokens.push(html);
        return key;
      };
      let s = String(text || '');
      s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));
      s = s.replace(/<u>([\s\S]*?)<\/u>/gi, (_, inner) => stash(`<u>${renderNoteMdInline(inner)}</u>`));
      s = escapeHtml(s);
      s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, alt, url) => {
        if (!isSafeNoteUrl(url, true)) return escapeHtml(alt || '');
        const safeSrc = escapeHtml(url);
        const safeAlt = alt || '图片';
        return stash(`<img src="${safeSrc}" alt="${safeAlt}" data-note-img-src="${safeSrc}" data-note-img-name="${safeAlt}" style="max-width:100%;border-radius:10px;" />`);
      });
      s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label, url) => {
        if (!isSafeNoteUrl(url, false)) return label;
        return stash(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
      });
      s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>');
      s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
      s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
      s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
      s = s.replace(/==([^=\n]+)==/g, '<vnote-mark type="1" vcolor="yellow">$1</vnote-mark>');
      s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
      s = s.replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
      s = s.replace(/\u0000NMD(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || '');
      return s;
    }

    function splitNoteMdTableRow(line) {
      let s = String(line || '').trim();
      if (s.startsWith('|')) s = s.slice(1);
      if (s.endsWith('|')) s = s.slice(0, -1);
      const cells = [];
      let cur = '';
      for (let i = 0; i < s.length; i += 1) {
        if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i += 1; }
        else if (s[i] === '|') { cells.push(cur.trim()); cur = ''; }
        else cur += s[i];
      }
      cells.push(cur.trim());
      return cells;
    }

    function isNoteMdTableSep(line) {
      return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
    }

    function markdownToNoteHtml(markdown) {
      const lines = String(markdown || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
      const out = [];
      let i = 0;
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { i += 1; continue; }
        const fm = line.match(/^(\s*)(```+|~~~+)\s*([a-zA-Z0-9_+-]*)\s*$/);
        if (fm) {
          const fence = fm[2];
          const lang = fm[3] || '';
          const codeLines = [];
          i += 1;
          while (i < lines.length && !lines[i].trim().startsWith(fence)) { codeLines.push(lines[i]); i += 1; }
          if (i < lines.length) i += 1;
          const langAttr = lang ? ` data-lang="${escapeHtml(lang)}" class="language-${escapeHtml(lang)}"` : '';
          out.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
          continue;
        }
        if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
          out.push('<vnote-divider size="1" text="null" type="line" vcolor="black"></vnote-divider>');
          i += 1;
          continue;
        }
        const hm = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
        if (hm) {
          out.push(`<h${hm[1].length}>${renderNoteMdInline(hm[2])}</h${hm[1].length}>`);
          i += 1;
          continue;
        }
        if (line.includes('|') && i + 1 < lines.length && isNoteMdTableSep(lines[i + 1])) {
          const head = splitNoteMdTableRow(line);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
            rows.push(splitNoteMdTableRow(lines[i]));
            i += 1;
          }
          const thead = `<thead><tr>${head.map((c) => `<th>${renderNoteMdInline(c)}</th>`).join('')}</tr></thead>`;
          const tbody = rows.length ? `<tbody>${rows.map((r) => `<tr>${head.map((_, ci) => `<td>${renderNoteMdInline(r[ci] || '')}</td>`).join('')}</tr>`).join('')}</tbody>` : '';
          out.push(`<table>${thead}${tbody}</table>`);
          continue;
        }
        if (/^\s*>\s?/.test(line)) {
          const qLines = [];
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            qLines.push(lines[i].replace(/^\s*>\s?/, ''));
            i += 1;
          }
          out.push(`<blockquote>${markdownToNoteHtml(qLines.join('\n'))}</blockquote>`);
          continue;
        }
        if (/^\s*[-*+]\s+\[([ xX])\]\s+/.test(line)) {
          const items = [];
          while (i < lines.length) {
            const tm = lines[i].match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
            if (!tm) break;
            items.push(`<todo-item done="${tm[1].toLowerCase() === 'x'}"><span style="font-size:16px;">${renderNoteMdInline(tm[2])}</span></todo-item>`);
            i += 1;
          }
          out.push(`<vnote-todo>${items.join('')}</vnote-todo>`);
          continue;
        }
        if (/^\s*[-*+]\s+/.test(line)) {
          const items = [];
          while (i < lines.length) {
            if (/^\s*[-*+]\s+\[([ xX])\]\s+/.test(lines[i])) break;
            const lm = lines[i].match(/^\s*[-*+]\s+(.*)$/);
            if (!lm) break;
            items.push(`<li>${renderNoteMdInline(lm[1])}</li>`);
            i += 1;
          }
          out.push(`<ul>${items.join('')}</ul>`);
          continue;
        }
        if (/^\s*\d+[.)]\s+/.test(line)) {
          const items = [];
          while (i < lines.length) {
            const lm = lines[i].match(/^\s*\d+[.)]\s+(.*)$/);
            if (!lm) break;
            items.push(`<li>${renderNoteMdInline(lm[1])}</li>`);
            i += 1;
          }
          out.push(`<ol>${items.join('')}</ol>`);
          continue;
        }
        const paraLines = [];
        while (i < lines.length) {
          const cur = lines[i];
          if (!cur.trim()) break;
          if (/^(#{1,6})\s+/.test(cur) || /^(\s*)(```+|~~~+)/.test(cur) || /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(cur) || /^\s*>\s?/.test(cur) || /^\s*[-*+]\s+/.test(cur) || /^\s*\d+[.)]\s+/.test(cur) || (cur.includes('|') && i + 1 < lines.length && isNoteMdTableSep(lines[i + 1]))) break;
          paraLines.push(cur);
          i += 1;
        }
        out.push(`<p style="text-align:left;"><span style="font-size:16px;">${paraLines.map((l) => renderNoteMdInline(l)).join('<br>')}</span></p>`);
      }
      return out.join('');
    }

    function noteDomInlineToMd(node, inTable = false) {
      if (!node) return '';
      if (node.nodeType === 3) {
        let t = String(node.textContent || '').replace(/\u200B/g, '');
        if (inTable) t = t.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
        return t;
      }
      if (node.nodeType !== 1) return '';
      const tag = node.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'vnote-font') return '';
      if (tag === 'br') return inTable ? ' ' : '\n';
      if (tag === 'vnote-symbol') {
        const st = String(node.getAttribute('type') || 'solid').toLowerCase();
        return st === 'arrow' ? '➜ ' : '● ';
      }
      if (tag === 'img') {
        const alt = (node.getAttribute('alt') || node.getAttribute('data-note-img-name') || '图片').replace(/[\[\]]/g, '');
        const src = node.getAttribute('src') || node.getAttribute('data-note-img-src') || '';
        return src ? `![${alt}](${src})` : `[图片: ${alt}]`;
      }
      const inner = Array.from(node.childNodes).map((c) => noteDomInlineToMd(c, inTable)).join('');
      if (!inner) return '';
      if (tag === 'code') return `\`${inner}\``;
      const lead = inner.match(/^\s*/)[0];
      const trail = inner.match(/\s*$/)[0];
      const core = inner.slice(lead.length, inner.length - trail.length);
      if (!core) return inner;
      if (tag === 'strong' || tag === 'b') return `${lead}**${core}**${trail}`;
      if (tag === 'em' || tag === 'i') return `${lead}*${core}*${trail}`;
      if (tag === 'del' || tag === 's' || tag === 'strike') return `${lead}~~${core}~~${trail}`;
      if (tag === 'vnote-mark' || tag === 'mark') return `${lead}==${core}==${trail}`;
      if (tag === 'u' || tag === 'vnote-underline') return `${lead}<u>${core}</u>${trail}`;
      if (tag === 'a') {
        const href = node.getAttribute('href') || '';
        return isSafeNoteUrl(href, false) ? `${lead}[${core}](${href})${trail}` : inner;
      }
      return inner;
    }

    function noteDomBlockToMd(el) {
      if (!el) return '';
      if (el.nodeType === 3) return String(el.textContent || '').replace(/\u200B/g, '').trim();
      if (el.nodeType !== 1) return '';
      const tag = el.tagName.toLowerCase();
      if (tag === 'vnote-divider' || tag === 'hr') {
        const txt = el.getAttribute('text');
        return txt && txt !== 'null' ? `---\n\n*${txt}*` : '---';
      }
      const hm = tag.match(/^h([1-6])$/);
      if (hm || tag === 'vnote-heading') {
        const lvl = hm ? Number(hm[1]) : Math.max(1, Math.min(6, Number(el.getAttribute('level') || 1) || 1));
        const txt = Array.from(el.childNodes).map((c) => noteDomInlineToMd(c)).join('').trim();
        return txt ? `${'#'.repeat(lvl)} ${txt}` : '';
      }
      if (tag === 'vnote-todo') {
        return Array.from(el.querySelectorAll('todo-item')).map((ti) => {
          const done = String(ti.getAttribute('done') || '').toLowerCase() === 'true';
          const txt = Array.from(ti.childNodes).filter((c) => !(c.nodeType === 1 && c.classList && c.classList.contains('vnote-todo-box'))).map((c) => noteDomInlineToMd(c)).join('').trim();
          return `- [${done ? 'x' : ' '}] ${txt}`;
        }).join('\n');
      }
      if (tag === 'ul' || tag === 'ol') {
        const ordered = tag === 'ol';
        return Array.from(el.children).filter((c) => c.tagName && c.tagName.toLowerCase() === 'li').map((li, idx) => {
          const txt = Array.from(li.childNodes).map((c) => noteDomInlineToMd(c)).join('').trim();
          return `${ordered ? `${idx + 1}.` : '-'} ${txt}`;
        }).join('\n');
      }
      if (tag === 'blockquote') {
        const inner = Array.from(el.childNodes).map(noteDomBlockToMd).filter(Boolean).join('\n\n');
        return inner ? inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') : '';
      }
      if (tag === 'pre') {
        const codeEl = el.querySelector('code');
        const lang = (codeEl && (codeEl.getAttribute('data-lang') || ((codeEl.className || '').match(/language-([\w-]+)/i) || [])[1])) || '';
        const text = (codeEl ? codeEl.textContent : el.textContent || '').replace(/\n$/, '');
        return `\`\`\`${lang}\n${text}\n\`\`\``;
      }
      if (tag === 'table' || tag === 'vnote-table') {
        const rows = Array.from(el.querySelectorAll('tr, table-tr')).map((tr) =>
          Array.from(tr.querySelectorAll('th, td, table-td')).map((td) =>
            Array.from(td.childNodes).map((c) => noteDomInlineToMd(c, true)).join('').trim()
          )
        ).filter((r) => r.length);
        if (!rows.length) return '';
        const cols = Math.max(...rows.map((r) => r.length), 1);
        const padRow = (r) => `| ${Array.from({ length: cols }, (_, ci) => r[ci] || '').join(' | ')} |`;
        return [padRow(rows[0]), `| ${Array(cols).fill('---').join(' | ')} |`, ...rows.slice(1).map(padRow)].join('\n');
      }
      if (tag === 'vnote-image') {
        const fn = el.getAttribute('filename') || el.getAttribute('guid') || '图片';
        const guid = el.getAttribute('guid') || '';
        const src = guid || fn ? `/api/notes/cloud-resource?noteGuid=${encodeURIComponent(state.notes.selectedGuid || '')}&guid=${encodeURIComponent(guid)}&name=${encodeURIComponent(fn)}` : '';
        return src ? `![${fn}](${src})` : `[图片: ${fn}]`;
      }
      if (tag === 'vnote-audio2' || tag === 'vnote-audio') return `🎵 ${el.getAttribute('name') || el.getAttribute('filename') || '音频附件'}`;
      if (tag === 'vnote-doc') return `📄 ${el.getAttribute('filename') || '文档附件'}`;
      if (tag === 'vnote-layout') {
        const parts = Array.from(el.children).filter((c) => c.tagName && c.tagName.toLowerCase() !== 'layout_height').map((c) => String(c.textContent || '').trim()).filter(Boolean);
        return parts.map((p) => `> ${p}`).join('\n');
      }
      return Array.from(el.childNodes).map((c) => noteDomInlineToMd(c)).join('').replace(/\n+$/g, '').trimEnd();
    }

    function noteHtmlToMarkdown(html) {
      const holder = document.createElement('div');
      holder.innerHTML = String(html || '');
      return Array.from(holder.childNodes).map(noteDomBlockToMd).filter(Boolean).join('\n\n').trim();
    }

    function getActiveNoteVnoteHtml() {
      if (state.notes.editorMode === 'markdown') {
        const mdInput = document.getElementById('noteMarkdownInput');
        return markdownToNoteHtml(mdInput ? mdInput.value : '');
      }
      const editor = document.getElementById('noteEditorBody');
      return serializeEditorHtmlToVnote(editor);
    }

    function updateNoteModeButtons() {
      const isMd = state.notes.editorMode === 'markdown';
      const btnRich = document.getElementById('noteModeBtnRich');
      const btnMd = document.getElementById('noteModeBtnMd');
      if (btnRich) btnRich.classList.toggle('active', !isMd);
      if (btnMd) btnMd.classList.toggle('active', isMd);
    }

    function renderNoteMarkdownPreview() {
      const mdInput = document.getElementById('noteMarkdownInput');
      const preview = document.getElementById('noteMarkdownPreview');
      if (!preview) return;
      const html = markdownToNoteHtml(mdInput ? mdInput.value : '');
      preview.innerHTML = hydrateNoteHtmlForEditor(html, state.notes.selectedGuid || '');
      const f = state.notes && state.notes.find;
      if (f && f.open && f.query) {
        const hits = applyNoteFindHighlightInDom(preview, f.query, f.caseSensitive);
        const idx = f.activeIndex >= 0 && f.activeIndex < hits.length ? f.activeIndex : -1;
        if (idx >= 0 && hits[idx]) hits[idx].classList.add('active');
      }
    }

    function onNoteMarkdownInput() {
      if (state.notes && state.notes.find && state.notes.find.open) {
        runNoteFind({ preserveIndex: true, scroll: false, focusEditor: false });
      } else {
        renderNoteMarkdownPreview();
      }
      updateNoteDirtyIndicator();
    }

    function setNoteEditorMode(mode) {
      const target = mode === 'markdown' ? 'markdown' : 'rich';
      const cur = state.notes.currentNote;
      if (cur && (cur.isHandwrite || Number(cur.type) === 100 || cur.isLocked || Number(cur.encryptType) === 1)) {
        showToast('手写或加锁笔记不支持切换编辑模式');
        return;
      }
      const editor = document.getElementById('noteEditorBody');
      const mdPane = document.getElementById('noteMarkdownPane');
      const mdInput = document.getElementById('noteMarkdownInput');
      if (!editor || !mdPane || !mdInput) return;
      if (state.notes.editorMode === target) return;

      clearNoteFindHighlights();
      if (target === 'markdown') {
        const vnoteHtml = serializeEditorHtmlToVnote(editor);
        mdInput.value = noteHtmlToMarkdown(vnoteHtml);
        state.notes.editorMode = 'markdown';
        editor.style.display = 'none';
        mdPane.style.display = 'grid';
        renderNoteMarkdownPreview();
        mdInput.focus();
      } else {
        const vnoteHtml = markdownToNoteHtml(mdInput.value || '');
        state.notes.editorMode = 'rich';
        mdPane.style.display = 'none';
        editor.style.display = '';
        editor.innerHTML = hydrateNoteHtmlForEditor(vnoteHtml, state.notes.selectedGuid || '');
        editor.focus();
      }
      updateNoteModeButtons();
      syncNoteFindReplaceReadonlyState();
      if (state.notes.find && state.notes.find.open) {
        runNoteFind({ preserveIndex: false, scroll: false, focusEditor: false });
      }
      updateNoteDirtyIndicator();
    }

    function noteMdWrapSelection(before, after, placeholder) {
      const mdInput = document.getElementById('noteMarkdownInput');
      if (!mdInput) return false;
      const start = mdInput.selectionStart || 0;
      const end = mdInput.selectionEnd || 0;
      const val = mdInput.value || '';
      const sel = val.slice(start, end) || placeholder || '';
      const inserted = `${before}${sel}${after}`;
      mdInput.value = val.slice(0, start) + inserted + val.slice(end);
      mdInput.focus();
      mdInput.selectionStart = start + before.length;
      mdInput.selectionEnd = start + before.length + sel.length;
      onNoteMarkdownInput();
      return true;
    }

    function noteMdInsertBlock(blockText) {
      const mdInput = document.getElementById('noteMarkdownInput');
      if (!mdInput) return false;
      const start = mdInput.selectionStart || 0;
      const val = mdInput.value || '';
      const prefix = start > 0 && val[start - 1] !== '\n' ? '\n' : '';
      const suffix = '\n';
      const chunk = `${prefix}${blockText}${suffix}`;
      mdInput.value = val.slice(0, start) + chunk + val.slice(start);
      mdInput.focus();
      const pos = start + chunk.length;
      mdInput.selectionStart = pos;
      mdInput.selectionEnd = pos;
      onNoteMarkdownInput();
      return true;
    }

    function noteFormatCmd(cmd) {
      if (state.notes.editorMode === 'markdown') {
        const map = {
          bold: ['**', '**', '加粗文本'],
          italic: ['*', '*', '斜体文本'],
          underline: ['<u>', '</u>', '下划线文本'],
          strikeThrough: ['~~', '~~', '删除线文本'],
        };
        const spec = map[cmd];
        if (spec) noteMdWrapSelection(spec[0], spec[1], spec[2]);
        return;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return;
      editor.focus();
      try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (_) {}
      document.execCommand(cmd, false);
      updateNoteDirtyIndicator();
    }

    function noteInsertStyledWrapper(tagName, attrs, fallbackText) {
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return;
      editor.focus();
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) return;
      const range = sel.getRangeAt(0);
      const el = document.createElement(tagName);
      Object.entries(attrs || {}).forEach(([k, v]) => el.setAttribute(k, v));
      if (!range.collapsed) {
        el.appendChild(range.extractContents());
      } else {
        el.textContent = fallbackText;
      }
      range.insertNode(el);
      const after = document.createRange();
      after.setStartAfter(el);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);
      updateNoteDirtyIndicator();
    }

    function noteApplyVcolor(vcolor) {
      noteInsertStyledWrapper('span', { vcolor }, '文本');
    }

    function noteToggleMark(vcolor) {
      if (state.notes.editorMode === 'markdown') {
        noteMdWrapSelection('==', '==', '重点标记');
        return;
      }
      noteInsertStyledWrapper('vnote-mark', { type: '1', vcolor }, '重点标记');
    }

    function noteInsertSymbol(type, vcolor) {
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return;
      editor.focus();
      const sym = document.createElement('vnote-symbol');
      sym.setAttribute('size', '1');
      sym.setAttribute('type', type);
      sym.setAttribute('vcolor', vcolor || 'red');
      const sel = window.getSelection();
      if (sel && sel.rangeCount && editor.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        range.collapse(true);
        range.insertNode(sym);
        const space = document.createTextNode(' ');
        sym.after(space);
        const after = document.createRange();
        after.setStartAfter(space);
        after.collapse(true);
        sel.removeAllRanges();
        sel.addRange(after);
      } else {
        editor.appendChild(sym);
      }
      editor.innerHTML = hydrateNoteHtmlForEditor(serializeEditorHtmlToVnote(editor), state.notes.selectedGuid);
      updateNoteDirtyIndicator();
    }

    function noteInsertDivider(type, vcolor) {
      if (state.notes.editorMode === 'markdown') {
        noteMdInsertBlock('---');
        return;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return;
      editor.focus();
      const div = document.createElement('vnote-divider');
      div.setAttribute('size', '1');
      div.setAttribute('text', 'null');
      div.setAttribute('type', type || 'line');
      div.setAttribute('vcolor', vcolor || 'red');
      const pAfter = document.createElement('p');
      pAfter.setAttribute('style', 'text-align:left;');
      pAfter.innerHTML = '<br class="vnote-empty-br" data-vnote-helper="1">';
      editor.appendChild(div);
      editor.appendChild(pAfter);
      editor.innerHTML = hydrateNoteHtmlForEditor(serializeEditorHtmlToVnote(editor), state.notes.selectedGuid);
      updateNoteDirtyIndicator();
    }

    function noteInsertTodo() {
      if (state.notes.editorMode === 'markdown') {
        noteMdInsertBlock('- [ ] 待办事项');
        return;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return;
      editor.focus();
      const todo = document.createElement('vnote-todo');
      const item = document.createElement('todo-item');
      item.setAttribute('done', 'false');
      item.innerHTML = '<span style="font-size:16px;">待办事项</span>';
      todo.appendChild(item);
      editor.appendChild(todo);
      editor.innerHTML = hydrateNoteHtmlForEditor(serializeEditorHtmlToVnote(editor), state.notes.selectedGuid);
      updateNoteDirtyIndicator();
    }

    function noteInsertHeading(level) {
      const lvl = Math.max(1, Math.min(6, Number(level) || 1));
      if (state.notes.editorMode === 'markdown') {
        noteMdInsertBlock(`${'#'.repeat(lvl)} 标题`);
        return;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return;
      editor.focus();
      try { document.execCommand('formatBlock', false, `H${lvl}`); } catch (_) {
        const h = document.createElement(`h${lvl}`);
        h.textContent = '标题';
        editor.appendChild(h);
      }
      updateNoteDirtyIndicator();
    }

    function noteInsertBlockquote() {
      if (state.notes.editorMode === 'markdown') {
        noteMdInsertBlock('> 引用内容');
        return;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return;
      editor.focus();
      const bq = document.createElement('blockquote');
      bq.innerHTML = '<p style="text-align:left;"><span style="font-size:16px;">引用内容</span></p>';
      editor.appendChild(bq);
      const trailingP = ensureNoteTrailingEditableParagraph(editor, true);
      placeCaretInNoteParagraph(editor, trailingP, false);
      updateNoteDirtyIndicator();
    }

    function noteInsertCodeBlock() {
      if (state.notes.editorMode === 'markdown') {
        noteMdInsertBlock('```\n代码内容\n```');
        return;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return;
      editor.focus();
      const pre = document.createElement('pre');
      pre.innerHTML = '<code>// 在此输入代码</code>';
      editor.appendChild(pre);
      const trailingP = ensureNoteTrailingEditableParagraph(editor, true);
      placeCaretInNoteParagraph(editor, trailingP, false);
      updateNoteDirtyIndicator();
    }

    function noteInsertTable() {
      if (state.notes.editorMode === 'markdown') {
        noteMdInsertBlock('| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 1 | 内容 2 | 内容 3 |');
        return;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return;
      editor.focus();
      const tbl = document.createElement('table');
      tbl.innerHTML = '<thead><tr><th>列 1</th><th>列 2</th><th>列 3</th></tr></thead><tbody><tr><td>内容 1</td><td>内容 2</td><td>内容 3</td></tr></tbody>';
      editor.appendChild(tbl);
      const trailingP = ensureNoteTrailingEditableParagraph(editor, true);
      placeCaretInNoteParagraph(editor, trailingP, false);
      updateNoteDirtyIndicator();
    }

    function triggerImportMarkdownFile() {
      const inp = document.getElementById('noteMdFileInput');
      if (!inp) return;
      inp.value = '';
      inp.click();
    }

    function onNoteMdFileSelected(ev) {
      const file = ev && ev.target && ev.target.files ? ev.target.files[0] : null;
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const mdText = String(reader.result || '');
        const titleInput = document.getElementById('noteTitleInput');
        if (titleInput && !titleInput.value.trim()) {
          const leadH1 = mdText.match(/^\s*#\s+(.+?)\s*$/m);
          const fallbackName = String(file.name || '').replace(/\.(md|markdown|txt)$/i, '').trim();
          titleInput.value = (leadH1 && leadH1[1]) ? leadH1[1].trim() : fallbackName;
        }
        const prevMode = state.notes.editorMode;
        const viewer = document.getElementById('noteHdwViewer');
        if (viewer) { viewer.classList.remove('on'); viewer.innerHTML = ''; }
        if (prevMode === 'markdown') {
          const editor = document.getElementById('noteEditorBody');
          const mdPane = document.getElementById('noteMarkdownPane');
          const fmtBar = document.getElementById('noteFormatBar');
          const mdInput = document.getElementById('noteMarkdownInput');
          if (editor) editor.style.display = 'none';
          if (fmtBar) fmtBar.style.display = '';
          if (mdPane) mdPane.style.display = 'grid';
          if (mdInput) mdInput.value = mdText;
          renderNoteMarkdownPreview();
        } else {
          showRichNoteEditor();
          const editor = document.getElementById('noteEditorBody');
          if (editor) {
            editor.setAttribute('contenteditable', 'true');
            editor.innerHTML = hydrateNoteHtmlForEditor(markdownToNoteHtml(mdText), state.notes.selectedGuid || '');
          }
        }
        updateNoteDirtyIndicator();
        showToast(`已导入 Markdown：${file.name}`, '', null, 'success');
      };
      reader.onerror = () => showToast('读取 Markdown 文件失败');
      reader.readAsText(file, 'utf-8');
    }

    /* ===== Note Export (PNG / Word .docx / TXT / Markdown .md & .zip) ===== */
    let _noteMdExportPayload = null;

    function toggleNoteExportMenu(ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      const menu = document.getElementById('noteExportMenu');
      const btn = document.getElementById('btnNoteExport');
      if (!menu) return;
      const open = menu.classList.toggle('open');
      if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    function closeNoteExportMenu() {
      const menu = document.getElementById('noteExportMenu');
      const btn = document.getElementById('btnNoteExport');
      if (menu) menu.classList.remove('open');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function switchNoteMdExportTab(tab) {
      const isSource = tab === 'source';
      const tabR = document.getElementById('noteMdTabRender');
      const tabS = document.getElementById('noteMdTabSource');
      const boxR = document.getElementById('noteMdExportRender');
      const boxS = document.getElementById('noteMdExportSource');
      if (tabR) tabR.classList.toggle('active', !isSource);
      if (tabS) tabS.classList.toggle('active', isSource);
      if (boxR) boxR.style.display = isSource ? 'none' : '';
      if (boxS) boxS.style.display = isSource ? '' : 'none';
    }

    function closeNoteMdExportModal() {
      closeModalEl('noteMdExportModal');
    }

    async function copyNoteExportMarkdown() {
      const md = (_noteMdExportPayload && _noteMdExportPayload.markdown) || (document.getElementById('noteMdExportSource')?.value || '');
      if (!md) return;
      try {
        await navigator.clipboard.writeText(md);
        showToast('已复制 Markdown 源码到剪贴板', '', null, 'success');
      } catch (_) {
        const ta = document.getElementById('noteMdExportSource');
        if (ta) {
          switchNoteMdExportTab('source');
          ta.select();
          try { document.execCommand('copy'); showToast('已复制 Markdown 源码', '', null, 'success'); } catch (__) {}
        }
      }
    }

    async function downloadNoteExportMd(mode = 'md') {
      const payload = _noteMdExportPayload;
      if (!payload) return;
      try {
        const res = await fetch('/api/notes/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload.requestBody, format: mode === 'md-zip' ? 'md-zip' : 'md' }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const fileName = mode === 'md-zip' ? (payload.zipFileName || 'note.zip') : (payload.fileName || 'note.md');
        triggerBlobDownload(blob, fileName);
        showToast(`已导出 ${fileName}`, '', null, 'success');
      } catch (err) {
        showToast(`导出 Markdown 失败: ${err.message}`);
      }
    }

    async function blobToDataUrl(blob) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || ''));
        fr.onerror = () => reject(new Error('读取图片失败'));
        fr.readAsDataURL(blob);
      });
    }

    async function exportRichNoteAsImage(title, html, updatedAtText) {
      const host = document.createElement('div');
      const noteFs = typeof getEffectiveNoteFontSize === 'function' ? getEffectiveNoteFontSize() : 15;
      host.style.cssText = `position:fixed;left:-99999px;top:0;width:840px;background:#ffffff;color:#1f2328;padding:40px 48px;box-sizing:border-box;font-family:"Microsoft YaHei","PingFang SC",system-ui,-apple-system,sans-serif;line-height:1.75;font-size:${noteFs}px;`;
      host.innerHTML = `
        <div style="border-bottom:1px solid #e5e7eb;padding-bottom:16px;margin-bottom:24px;">
          <div style="font-size:28px;font-weight:700;line-height:1.35;color:#111827;">${escapeHtml(title || '无标题笔记')}</div>
          ${updatedAtText ? `<div style="font-size:12px;color:#6b7280;margin-top:8px;">更新时间：${escapeHtml(updatedAtText)}</div>` : ''}
        </div>
        <div class="note-export-img-body">${hydrateNoteHtmlForEditor(html || '', state.notes.selectedGuid || '', { scaleInlineFontSize: false })}</div>
        <div style="margin-top:28px;padding-top:12px;border-top:1px solid #f1f5f9;font-size:11px;color:#9ca3af;text-align:right;">由 vivo 轻连 · 原子笔记导出</div>
      `;
      host.querySelectorAll('.vnote-img-actions, .vnote-img-badge, [data-vnote-trailing-pad="1"]').forEach((el) => el.remove());
      host.querySelectorAll('audio').forEach((el) => {
        const p = document.createElement('div');
        p.style.cssText = 'font-size:13px;color:#4b5563;';
        p.textContent = '[音频附件]';
        el.replaceWith(p);
      });
      // Inline light-mode styles for common rich elements inside SVG foreignObject
      host.querySelectorAll('h1').forEach((el) => { el.style.cssText += 'font-size:24px;font-weight:700;margin:16px 0 8px;'; });
      host.querySelectorAll('h2').forEach((el) => { el.style.cssText += 'font-size:20px;font-weight:700;margin:14px 0 7px;'; });
      host.querySelectorAll('h3').forEach((el) => { el.style.cssText += 'font-size:17px;font-weight:700;margin:12px 0 6px;'; });
      host.querySelectorAll('p').forEach((el) => { el.style.margin = '0 0 8px'; });
      host.querySelectorAll('blockquote').forEach((el) => { el.style.cssText += 'margin:10px 0;padding:8px 14px;border-left:4px solid #3b82f6;background:#f3f6fa;color:#374151;border-radius:0 8px 8px 0;'; });
      host.querySelectorAll('pre').forEach((el) => { el.style.cssText += 'margin:10px 0;padding:12px 14px;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:10px;font-family:Consolas,monospace;font-size:13px;white-space:pre-wrap;'; });
      host.querySelectorAll('code').forEach((el) => { if (el.parentElement && el.parentElement.tagName.toLowerCase() !== 'pre') el.style.cssText += 'background:#f1f5f9;padding:1px 5px;border-radius:4px;font-family:Consolas,monospace;font-size:0.9em;'; });
      host.querySelectorAll('table, vnote-table').forEach((el) => { el.style.cssText += 'border-collapse:collapse;width:100%;margin:10px 0;display:table;'; });
      host.querySelectorAll('th, td, table-td').forEach((el) => { el.style.cssText += 'border:1px solid #cbd5e1;padding:7px 10px;text-align:left;'; });
      host.querySelectorAll('th').forEach((el) => { el.style.background = '#eef2f7'; el.style.fontWeight = '600'; });
      host.querySelectorAll('vnote-mark').forEach((el) => { el.style.cssText += 'background:#fff3a8;padding:1px 4px;border-radius:3px;'; });
      host.querySelectorAll('todo-item').forEach((el) => {
        const done = String(el.getAttribute('done') || '').toLowerCase() === 'true';
        el.style.cssText += 'display:flex;align-items:flex-start;gap:8px;margin:4px 0;' + (done ? 'color:#6b7280;text-decoration:line-through;' : '');
        const box = el.querySelector('.vnote-todo-box');
        if (box) box.outerHTML = `<span style="display:inline-block;min-width:16px;font-weight:700;color:${done ? '#16a34a' : '#2563eb'};">${done ? '☑' : '☐'}</span>`;
      });
      host.querySelectorAll('vnote-divider').forEach((el) => {
        el.style.cssText += 'display:block;border-top:1px solid #cbd5e1;margin:14px 0;';
        el.innerHTML = '';
      });
      host.querySelectorAll('img').forEach((im) => {
        im.style.maxWidth = '100%';
        im.style.height = 'auto';
        im.style.borderRadius = '10px';
        im.style.display = 'block';
        im.style.margin = '8px 0';
        im.removeAttribute('loading');
        im.removeAttribute('onerror');
      });

      document.body.appendChild(host);
      try {
        // Inline every image as data: URL so foreignObject canvas never taints
        const imgs = Array.from(host.querySelectorAll('img'));
        for (const im of imgs) {
          const src = im.getAttribute('data-note-img-src') || im.getAttribute('src') || '';
          if (!src || src.startsWith('data:')) continue;
          try {
            const resp = await fetch(src);
            if (!resp.ok) continue;
            const b = await resp.blob();
            im.setAttribute('src', await blobToDataUrl(b));
          } catch (_) {}
        }

        const width = 840;
        const height = Math.max(240, Math.ceil(host.scrollHeight));
        const maxCanvasPx = 14000;
        const scale = height * 2 > maxCanvasPx ? Math.max(1, maxCanvasPx / height) : 2;
        const xhtml = new XMLSerializer().serializeToString(host);
        const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml">${xhtml}</div></foreignObject></svg>`;
        const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgStr)}`;

        const imgEl = await loadNoteImageElement(svgUrl);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(scale, scale);
        ctx.drawImage(imgEl, 0, 0);

        const pngBlob = await new Promise((resolve, reject) => {
          canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('生成 PNG 失败'))), 'image/png');
        });
        const fileName = `${sanitizeNoteDownloadName(title || 'note', 'note')}.png`;
        triggerBlobDownload(pngBlob, fileName);
        showToast(`已导出图片 ${fileName}`, '', null, 'success');
      } catch (err) {
        // Fallback: pure 2D canvas text export
        const text = (host.innerText || title || '').trim();
        const lines = text.split('\n');
        const w = 840;
        const lineH = 26;
        const h = Math.min(14000, Math.max(240, lines.length * lineH + 80));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#1f2328';
        ctx.font = '15px "Microsoft YaHei", sans-serif';
        let y = 48;
        for (const ln of lines) {
          if (y > h - 30) break;
          ctx.fillText(ln.slice(0, 62), 40, y);
          y += lineH;
        }
        const blob = await new Promise((resolve, reject) => {
          canvas.toBlob((b) => (b ? resolve(b) : reject(err)), 'image/png');
        });
        const fileName = `${sanitizeNoteDownloadName(title || 'note', 'note')}.png`;
        triggerBlobDownload(blob, fileName);
        showToast(`已导出图片 ${fileName}（纯文本降级渲染）`, '', null, 'success');
      } finally {
        host.remove();
      }
    }

    async function exportCurrentNote(format) {
      if (isDemoMode()) {
        showToast('演示模式：模拟界面暂不调用真实导出接口', '', null, 'warn');
        return;
      }
      const cur = state.notes.currentNote;
      const isHandwrite = Boolean(cur && (cur.isHandwrite || Number(cur.type) === 100));
      const title = (document.getElementById('noteTitleInput')?.value || (cur && (cur.title || cur.titleText)) || '').trim() || '无标题笔记';
      const ts = cur ? Number(cur.updateTime || cur.contentUpdateTime || cur.createTime || 0) : 0;
      const updatedAt = ts ? new Date(ts).toLocaleString() : '';
      const guid = state.notes.selectedGuid || (cur && cur.guid) || '';
      const html = isHandwrite ? '' : getActiveNoteVnoteHtml();
      const requestBody = {
        guid,
        title,
        content: html,
        updatedAt,
        isHandwrite,
        plainText: (cur && cur.plainText) || '',
      };

      if (format === 'image') {
        if (isHandwrite) {
          await downloadHandwritingPages('png');
          return;
        }
        await exportRichNoteAsImage(title, html, updatedAt);
        return;
      }

      if (format === 'md') {
        try {
          const res = await api('/api/notes/export', 'POST', { ...requestBody, format: 'md-preview' });
          _noteMdExportPayload = {
            requestBody,
            markdown: res.markdown || '',
            fileName: res.fileName || `${sanitizeNoteDownloadName(title, 'note')}.md`,
            zipFileName: res.zipFileName || `${sanitizeNoteDownloadName(title, 'note')}.zip`,
          };
          const renderBox = document.getElementById('noteMdExportRender');
          const srcBox = document.getElementById('noteMdExportSource');
          const hint = document.getElementById('noteMdExportHint');
          const zipBtn = document.getElementById('btnExportMdZip');
          if (renderBox) renderBox.innerHTML = hydrateNoteHtmlForEditor(res.renderedHtml || markdownToNoteHtml(res.markdown || ''), guid);
          if (srcBox) srcBox.value = res.markdown || '';
          if (hint) {
            hint.textContent = res.hasAttachments
              ? `检测到 ${res.attachmentCount} 个图片/附件资源，建议导出为「含附件 .zip」以离线保留全部资源。`
              : '纯文本/Markdown 笔记，可直接导出 .md 文件或复制源码。';
          }
          if (zipBtn) zipBtn.style.display = res.hasAttachments ? '' : 'none';
          switchNoteMdExportTab('render');
          openModalEl('noteMdExportModal');
        } catch (err) {
          showToast(`生成 Markdown 预览失败: ${err.message}`);
        }
        return;
      }

      if (format === 'txt' || format === 'docx') {
        try {
          const res = await fetch('/api/notes/export', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...requestBody, format }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const ext = format === 'docx' ? 'docx' : 'txt';
          const fileName = `${sanitizeNoteDownloadName(title, 'note')}.${ext}`;
          triggerBlobDownload(blob, fileName);
          showToast(`已导出 ${fileName}`, '', null, 'success');
        } catch (err) {
          showToast(`导出 ${format.toUpperCase()} 失败: ${err.message}`);
        }
      }
    }

    function getMaxNoteHdwZoom() {
      return document.body.classList.contains('note-standalone') ? 500 : 250;
    }

    function setNoteHdwZoom(val) {
      const maxZoom = getMaxNoteHdwZoom();
      const pct = Math.max(50, Math.min(maxZoom, Number(val) || 100));
      state.notes.hdwZoom = pct;
      const lbl = document.getElementById('hdwZoomLabel');
      if (lbl) lbl.textContent = `${pct}%`;
      document.querySelectorAll('#noteHdwViewer .note-hdw-page').forEach((pg) => {
        pg.style.width = `${Math.round(7.6 * pct)}px`;
      });
    }

    async function renderHandwritingNote(note) {
      const viewer = document.getElementById('noteHdwViewer');
      const editor = document.getElementById('noteEditorBody');
      const mdPane = document.getElementById('noteMarkdownPane');
      const fmtBar = document.getElementById('noteFormatBar');
      state.notes.editorMode = 'rich';
      closeNoteFindBar();
      updateNoteModeButtons();
      if (editor) editor.style.display = 'none';
      if (mdPane) mdPane.style.display = 'none';
      if (fmtBar) fmtBar.style.display = 'none';
      updateNoteWordCount();
      if (!viewer) return;
      state.notes.hdwData = null;
      viewer.classList.add('on');
      viewer.innerHTML = '<div class="empty">正在从云端解包手写笔记画布...</div>';
      try {
        const res = await api(`/api/notes/hdw-pages?guid=${encodeURIComponent(note.guid)}`);
        const pages = Array.isArray(res.pages) ? res.pages : [];
        if (!pages.length) {
          viewer.innerHTML = '<div class="empty">该手写笔记暂无可预览页面</div>';
          return;
        }
        state.notes.hdwData = {
          guid: note.guid,
          title: note.title || note.titleText || '手写笔记',
          pages,
        };
        const maxZoom = getMaxNoteHdwZoom();
        const zoom = Math.max(50, Math.min(maxZoom, state.notes.hdwZoom || 100));
        state.notes.hdwZoom = zoom;
        const pagesHtml = pages.map((p, idx) => {
          const bgSrc = p.backgroundUrl || p.srcUrl || '';
          const layersHtml = (p.layerUrls || []).map((lu) => `<img class="hdw-layer" src="${escapeHtml(lu)}" alt="layer" />`).join('');
          return `
            <div class="note-hdw-page" ondblclick="openHdwPageLightbox(${idx})" style="width:${Math.round(7.6 * zoom)}px;" title="第 ${idx + 1} 页（双击放大）">
              ${bgSrc ? `<img class="hdw-bg" src="${escapeHtml(bgSrc)}" alt="page-${idx + 1}" />` : ''}
              ${layersHtml}
            </div>
          `;
        }).join('');
        const ocr = note.plainText && note.plainText !== '[手写笔记]' ? note.plainText : '';
        viewer.innerHTML = `
          <div class="note-hdw-toolbar">
            <span class="hint" style="margin:0;">✍️ 手写笔记只读预览（共 ${pages.length} 页 · 双击画布放大，最高 ${maxZoom}%）</span>
            <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap;">
              <span class="hint" style="margin:0;">缩放</span>
              <input type="range" min="50" max="${maxZoom}" step="10" value="${zoom}" oninput="setNoteHdwZoom(this.value)" style="width:110px;" />
              <span id="hdwZoomLabel" class="hint" style="margin:0;min-width:40px;">${zoom}%</span>
              <button class="sm" type="button" onclick="openHdwPageLightbox(0)">放大查看</button>
              <button class="sm" type="button" onclick="downloadHandwritingPages('png')">下载 PNG</button>
              <button class="sm" type="button" onclick="downloadHandwritingPages('jpg')">下载 JPG</button>
            </div>
          </div>
          <div class="note-hdw-pages">${pagesHtml}</div>
          ${ocr ? `<details class="note-hdw-ocr"><summary style="cursor:pointer;">笔迹识别文本 (OCR)</summary><div style="margin-top:6px;">${escapeHtml(ocr)}</div></details>` : ''}
        `;
        updateNoteWordCount();
      } catch (err) {
        viewer.innerHTML = `<div class="empty">手写笔记加载失败：${escapeHtml(err.message)}</div>`;
      }
    }

    function setupNoteMarkdownShortcuts(editor) {
      if (!editor || editor.dataset.vnMdShortcutsInit) return;
      editor.dataset.vnMdShortcutsInit = '1';
      editor.addEventListener('keydown', (e) => {
        if (state.notes.editorMode !== 'rich') return;
        if (editor.getAttribute('contenteditable') === 'false') return;
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
        let node = sel.anchorNode;
        let block = node && node.nodeType === 1 ? node : (node ? node.parentElement : null);
        while (block && block !== editor && block.parentElement !== editor) {
          block = block.parentElement;
        }
        if (!block || block === editor) return;
        const bTag = block.tagName ? block.tagName.toLowerCase() : '';
        if (bTag !== 'p' && bTag !== 'div') return;
        const text = String(block.textContent || '').replace(/\u200B/g, '');

        if (e.key === ' ') {
          const hm = text.match(/^(#{1,6})$/);
          if (hm) {
            e.preventDefault();
            const h = document.createElement(`h${hm[1].length}`);
            h.innerHTML = '<br class="vnote-empty-br" data-vnote-helper="1">';
            block.replaceWith(h);
            placeCaretInNoteParagraph(editor, h, false);
            updateNoteDirtyIndicator();
            return;
          }
          if (text === '>') {
            e.preventDefault();
            const bq = document.createElement('blockquote');
            const p = createNoteEmptyParagraph(false);
            bq.appendChild(p);
            block.replaceWith(bq);
            placeCaretInNoteParagraph(editor, p, false);
            updateNoteDirtyIndicator();
            return;
          }
          if (text === '[]' || text === '[ ]' || text === '[x]' || text === '[X]' || text === '- []' || text === '- [ ]' || text === '- [x]' || text === '- [X]') {
            e.preventDefault();
            const done = /x/i.test(text);
            const todo = document.createElement('vnote-todo');
            const item = document.createElement('todo-item');
            item.setAttribute('done', done ? 'true' : 'false');
            item.innerHTML = '<span style="font-size:16px;"></span>';
            todo.appendChild(item);
            block.replaceWith(todo);
            editor.innerHTML = hydrateNoteHtmlForEditor(serializeEditorHtmlToVnote(editor), state.notes.selectedGuid || '');
            const allTodoItems = editor.querySelectorAll('todo-item');
            const lastItem = allTodoItems[allTodoItems.length - 1];
            if (lastItem) {
              const span = lastItem.querySelector('span:not(.vnote-todo-box)') || lastItem;
              placeCaretInNoteParagraph(editor, span, true);
            }
            updateNoteDirtyIndicator();
            return;
          }
          if (text === '-' || text === '*') {
            e.preventDefault();
            const ul = document.createElement('ul');
            const li = document.createElement('li');
            li.innerHTML = '<br>';
            ul.appendChild(li);
            block.replaceWith(ul);
            placeCaretInNoteParagraph(editor, li, false);
            updateNoteDirtyIndicator();
            return;
          }
          if (/^1\.$/.test(text)) {
            e.preventDefault();
            const ol = document.createElement('ol');
            const li = document.createElement('li');
            li.innerHTML = '<br>';
            ol.appendChild(li);
            block.replaceWith(ol);
            placeCaretInNoteParagraph(editor, li, false);
            updateNoteDirtyIndicator();
            return;
          }
        } else if (e.key === 'Enter' && /^(---|[*]{3}|_{3})$/.test(text.trim())) {
          e.preventDefault();
          const div = document.createElement('vnote-divider');
          div.setAttribute('size', '1');
          div.setAttribute('text', 'null');
          div.setAttribute('type', 'line');
          div.setAttribute('vcolor', 'black');
          const pAfter = createNoteEmptyParagraph(false);
          block.replaceWith(div);
          div.after(pAfter);
          editor.innerHTML = hydrateNoteHtmlForEditor(serializeEditorHtmlToVnote(editor), state.notes.selectedGuid || '');
          const divs = editor.querySelectorAll('vnote-divider');
          const lastDiv = divs[divs.length - 1];
          if (lastDiv && lastDiv.nextElementSibling) {
            placeCaretInNoteParagraph(editor, lastDiv.nextElementSibling, false);
          }
          updateNoteDirtyIndicator();
        }
      });
    }

    function showRichNoteEditor() {
      const viewer = document.getElementById('noteHdwViewer');
      const editor = document.getElementById('noteEditorBody');
      const mdPane = document.getElementById('noteMarkdownPane');
      const fmtBar = document.getElementById('noteFormatBar');
      state.notes.editorMode = 'rich';
      updateNoteModeButtons();
      if (viewer) { viewer.classList.remove('on'); viewer.innerHTML = ''; }
      if (mdPane) mdPane.style.display = 'none';
      if (editor) {
        editor.style.display = '';
        if (!editor.dataset.vnEnterInit) {
          editor.dataset.vnEnterInit = '1';
          editor.addEventListener('focus', () => {
            try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (_) {}
          });
        }
        setupNoteMarkdownShortcuts(editor);
      }
      if (fmtBar) fmtBar.style.display = '';
    }

    async function syncNotes(silent = false) {
      if (isDemoMode()) {
        if (!state.notes.loaded || _demoRealAppBackup === null) {
          enterDemoAppMocks();
        } else {
          renderNoteBookList();
          renderNotesList();
        }
        if (!silent) showToast('演示模式：已加载模拟笔记', '', null, 'success');
        return;
      }
      const btn = document.getElementById('btnSyncNotes');
      if (btn) { btn.disabled = true; btn.textContent = '同步中...'; }
      try {
        const res = await api('/api/notes/sync', 'POST', {});
        state.notes.books = res.notebooks || res.books || [];
        state.notes.notes = res.notes || [];
        state.notes.stats = res.stats || null;
        state.notes.loaded = true;
        renderNoteBookList();
        renderNotesList();
      } catch (err) {
        if (!silent) showToast(`笔记同步失败: ${err.message}`);
        const el = document.getElementById('noteBookList');
        if (el && !state.notes.loaded) {
          el.innerHTML = `<div class="empty">${escapeHtml(err.message)}</div>`;
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '同步云端笔记到电脑'; }
      }
    }

    function onSyncNotesClick() {
      guardNoteUnsaved('同步笔记前', async () => {
        await syncNotes(false);
        const curGuid = state.notes.selectedGuid;
        if (curGuid && (state.notes.notes || []).some((n) => String(n.guid) === String(curGuid))) {
          await openNoteDetail(curGuid, { force: true });
        }
      });
    }

    function renderNoteBookList() {
      const box = document.getElementById('noteBookList');
      const sel = document.getElementById('noteBookSelect');
      const books = state.notes.books || [];
      const allNotes = state.notes.notes || [];
      const stats = state.notes.stats || {};
      const totalCnt = allNotes.length;
      const lockedCnt = allNotes.filter((n) => n.isLocked || Number(n.encryptType) === 1).length;
      const uncatCnt = allNotes.filter((n) => !(n.isLocked || Number(n.encryptType) === 1) && String(n.noteBookGuid || '0') === '0').length;

      if (sel) {
        const cur = sel.value;
        sel.innerHTML = '<option value="">未分类</option>' + books.map((b) => `<option value="${escapeHtml(b.guid)}">${escapeHtml(b.nameNew || b.name || '未命名')}</option>`).join('');
        if (cur && books.some((b) => String(b.guid) === String(cur))) sel.value = cur;
      }
      if (!box) return;

      const sysItems = [
        { guid: '__all__', icon: '📑', name: '全部', count: stats.totalNotes !== undefined ? Math.max(stats.totalNotes, totalCnt) : totalCnt },
        { guid: '0', icon: '📂', name: '未分类', count: uncatCnt },
        { guid: '__locked__', icon: '🔒', name: '已加锁', count: lockedCnt },
      ];
      const mkBtn = (b) => `
        <button class="note-book-btn ${state.notes.selectedBook === b.guid ? 'active' : ''}" onclick="selectNoteBook('${escapeHtml(b.guid)}')">
          <span style="min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${b.icon ? `${b.icon} ` : '📁 '}${escapeHtml(b.nameNew || b.name || '未命名笔记本')}</span>
          <span class="note-book-count">${b.count !== undefined ? b.count : ''}</span>
        </button>
      `;
      const sysHtml = sysItems.map(mkBtn).join('');
      const folderHeader = books.length ? '<div class="note-book-section">我的文件夹</div>' : '';
      const folderHtml = books.map((b) => {
        const cnt = b.count !== undefined ? b.count : allNotes.filter((n) => !(n.isLocked || Number(n.encryptType) === 1) && String(n.noteBookGuid) === String(b.guid)).length;
        return mkBtn({ ...b, count: cnt });
      }).join('');
      box.innerHTML = '<div id="noteBookIndicator" class="ui-slide-indicator notebook-ind" aria-hidden="true"></div>' + sysHtml + folderHeader + folderHtml;
      syncNoteBookSlideIndicator();
    }

    function selectNoteBook(bookGuid) {
      state.notes.selectedBook = bookGuid;
      renderNoteBookList();
      renderNotesList();
    }

    function renderNotesList() {
      const box = document.getElementById('notesListBox');
      if (!box) return;
      const q = (document.getElementById('noteSearchInput')?.value || '').trim().toLowerCase();
      const sb = state.notes.selectedBook || '__all__';
      const sortBy = state.notes.sortBy === 'create' ? 'create' : 'update';
      const sortOrder = state.notes.sortOrder === 'asc' ? 'asc' : 'desc';
      const dir = sortOrder === 'asc' ? 1 : -1;
      const getPrimaryTs = (n) => (sortBy === 'create'
        ? Number((n && (n.createTime || n.updateTime || n.contentUpdateTime)) || 0)
        : Number((n && (n.updateTime || n.contentUpdateTime || n.createTime)) || 0));
      const getSecondaryTs = (n) => (sortBy === 'create'
        ? Number((n && (n.updateTime || n.contentUpdateTime || n.createTime)) || 0)
        : Number((n && (n.createTime || n.updateTime || n.contentUpdateTime)) || 0));
      const filtered = (state.notes.notes || []).filter((n) => {
        const isLocked = Boolean(n.isLocked || Number(n.encryptType) === 1);
        const bg = String(n.noteBookGuid || '0');
        if (sb === '__locked__') {
          if (!isLocked) return false;
        } else if (sb === '0') {
          if (isLocked || bg !== '0') return false;
        } else if (sb !== '__all__') {
          if (isLocked || bg !== String(sb)) return false;
        }
        if (q) {
          const hay = `${n.titleText || n.title || ''} ${n.previewText || n.preview || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }).sort((a, b) => {
        const aPin = Boolean(a && (a.isPinned || Number(a.stickTop) === 1 || a.stickTop === true));
        const bPin = Boolean(b && (b.isPinned || Number(b.stickTop) === 1 || b.stickTop === true));
        if (aPin !== bPin) return bPin ? 1 : -1;
        if (aPin && bPin) {
          const pinDiff = Number(b.stickTopTime || 0) - Number(a.stickTopTime || 0);
          if (pinDiff !== 0) return pinDiff;
        }
        const primaryDiff = getPrimaryTs(a) - getPrimaryTs(b);
        if (primaryDiff !== 0) return primaryDiff * dir;
        const secondaryDiff = getSecondaryTs(a) - getSecondaryTs(b);
        if (secondaryDiff !== 0) return secondaryDiff * dir;
        return String((a && a.guid) || '').localeCompare(String((b && b.guid) || ''));
      });
      if (!filtered.length) {
        box.innerHTML = '<div class="empty">暂无匹配的笔记</div>';
        return;
      }
      const timeLabelPrefix = sortBy === 'create' ? '创建 ' : '修改 ';
      box.innerHTML = filtered.map((n) => {
        const ts = getPrimaryTs(n);
        const timeStr = ts ? new Date(ts).toLocaleString() : '';
        const badges = [];
        if (n.isPinned || Number(n.stickTop) === 1) badges.push('<span title="置顶">📌</span>');
        if (n.isHandwrite || Number(n.type) === 100) badges.push('<span title="手写笔记">✍️</span>');
        if (n.isLocked || Number(n.encryptType) === 1) badges.push('<span title="已加锁">🔒</span>');
        return `
          <div class="note-card ${state.notes.selectedGuid === n.guid ? 'active' : ''}" onclick="openNoteDetail('${escapeHtml(n.guid)}')">
            <div class="note-card-head">
              <div class="note-card-title">${escapeHtml(n.titleText || n.title || '无标题笔记')}</div>
              ${badges.length ? `<div class="note-card-badges">${badges.join('')}</div>` : ''}
            </div>
            <div class="note-card-sub">${escapeHtml(n.previewText || n.preview || '(空白)')}</div>
            ${timeStr ? `<div class="note-card-meta">${timeLabelPrefix}${escapeHtml(timeStr)}</div>` : ''}
          </div>
        `;
      }).join('');
    }

    function countNoteTextStats(text) {
      const cleaned = String(text || '').replace(/[\u200B-\u200D\uFEFF]/g, '');
      const chars = cleaned.replace(/\s+/g, '').length;
      const charsWithSpaces = cleaned.replace(/\r?\n/g, '').length;
      return { chars, charsWithSpaces };
    }

    function findLiteralRanges(text, query, caseSensitive = false) {
      const src = String(text || '');
      const needle = String(query || '');
      if (!needle) return [];
      const hay = caseSensitive ? src : src.toLowerCase();
      const target = caseSensitive ? needle : needle.toLowerCase();
      if (!target) return [];
      const ranges = [];
      let pos = 0;
      while (pos <= hay.length - target.length) {
        const idx = hay.indexOf(target, pos);
        if (idx === -1) break;
        ranges.push({ start: idx, end: idx + target.length });
        pos = idx + target.length;
      }
      return ranges;
    }

    function extractActiveNoteBodyTextForCount() {
      const cur = state.notes && state.notes.currentNote;
      if (cur && (cur.isHandwrite || Number(cur.type) === 100)) {
        const rawOcr = cur.plainText && cur.plainText !== '[手写笔记]' ? String(cur.plainText) : '';
        if (rawOcr) return rawOcr;
        const ocrEl = document.querySelector('#noteHdwViewer .note-hdw-ocr div');
        return ocrEl ? String(ocrEl.textContent || '') : '';
      }
      const stripNodeText = (root) => {
        if (!root) return '';
        const clone = root.cloneNode(true);
        clone.querySelectorAll('mark[data-vnote-find="1"]').forEach((mark) => {
          const parent = mark.parentNode;
          if (!parent) return;
          while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
          parent.removeChild(mark);
        });
        clone.querySelectorAll('[data-vnote-helper="1"], [data-vnote-hydrated="1"], layout_height').forEach((el) => el.remove());
        return String(clone.textContent || '');
      };
      if (state.notes && state.notes.editorMode === 'markdown') {
        const mdInput = document.getElementById('noteMarkdownInput');
        const holder = document.createElement('div');
        holder.innerHTML = markdownToNoteHtml(mdInput ? mdInput.value : '');
        return stripNodeText(holder);
      }
      const editor = document.getElementById('noteEditorBody');
      return stripNodeText(editor);
    }

    function updateNoteWordCount() {
      const totalEl = document.getElementById('noteWordCountTotal');
      const detailEl = document.getElementById('noteWordCountDetail');
      const timeEl = document.getElementById('noteStatusTime');
      const hintBtn = document.getElementById('btnNoteFontSizeHint');
      if (hintBtn) hintBtn.textContent = `默认字号 ${getEffectiveNoteFontSize()}px`;
      if (!totalEl) return;

      const cur = state.notes && state.notes.currentNote;
      const isHandwrite = Boolean(cur && (cur.isHandwrite || Number(cur.type) === 100));
      const titleText = document.getElementById('noteTitleInput')?.value || '';
      const bodyText = extractActiveNoteBodyTextForCount();
      const titleStats = countNoteTextStats(titleText);
      const bodyStats = countNoteTextStats(bodyText);
      const total = titleStats.chars + bodyStats.chars;
      totalEl.textContent = String(total);
      if (detailEl) {
        if (isHandwrite) {
          detailEl.textContent = bodyStats.chars > 0 ? `手写笔记 · 识别正文 ${bodyStats.chars} 字` : '手写笔记';
        } else if (titleStats.chars > 0) {
          detailEl.textContent = `正文 ${bodyStats.chars} · 标题 ${titleStats.chars}`;
        } else {
          detailEl.textContent = `正文 ${bodyStats.chars} 字`;
        }
      }
      if (timeEl) {
        const cTs = cur ? Number(cur.createTime || 0) : 0;
        const uTs = cur ? Number(cur.updateTime || cur.contentUpdateTime || 0) : 0;
        const fmt = (ms) => {
          const d = new Date(ms);
          return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        };
        const parts = [];
        if (uTs) parts.push(`修改 ${fmt(uTs)}`);
        if (cTs && (!uTs || Math.abs(cTs - uTs) > 60000)) parts.push(`创建 ${fmt(cTs)}`);
        timeEl.textContent = parts.join(' · ');
      }
    }

    function isNoteFindReplaceReadonly() {
      const cur = state.notes && state.notes.currentNote;
      if (cur && (cur.isHandwrite || Number(cur.type) === 100 || cur.isLocked || Number(cur.encryptType) === 1)) {
        return true;
      }
      const editor = document.getElementById('noteEditorBody');
      if (state.notes && state.notes.editorMode !== 'markdown' && editor && editor.getAttribute('contenteditable') === 'false') {
        return true;
      }
      return false;
    }

    function syncNoteFindReplaceReadonlyState() {
      const readonly = isNoteFindReplaceReadonly();
      const repInp = document.getElementById('noteReplaceInput');
      const btnOne = document.getElementById('btnNoteReplaceOne');
      const btnAll = document.getElementById('btnNoteReplaceAll');
      if (repInp) repInp.disabled = readonly;
      if (btnOne) btnOne.disabled = readonly;
      if (btnAll) btnAll.disabled = readonly;
    }

    function updateNoteFindCountUi() {
      const f = state.notes && state.notes.find;
      const cntEl = document.getElementById('noteFindCount');
      const caseBtn = document.getElementById('btnNoteFindCase');
      if (caseBtn && f) {
        caseBtn.classList.toggle('active', Boolean(f.caseSensitive));
        caseBtn.setAttribute('aria-pressed', f.caseSensitive ? 'true' : 'false');
      }
      if (!cntEl || !f) return;
      const total = Array.isArray(f.matches) ? f.matches.length : 0;
      if (!f.query || !total) {
        cntEl.textContent = '0 / 0';
      } else {
        const idx = f.activeIndex >= 0 && f.activeIndex < total ? f.activeIndex + 1 : 1;
        cntEl.textContent = `${idx} / ${total}`;
      }
    }

    function clearNoteFindHighlights() {
      const unwrapMarks = (root) => {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        const marks = Array.from(root.querySelectorAll('mark[data-vnote-find="1"]'));
        if (!marks.length) return;
        const parents = new Set();
        for (const mark of marks) {
          const parent = mark.parentNode;
          if (!parent) continue;
          parents.add(parent);
          while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
          parent.removeChild(mark);
        }
        parents.forEach((p) => {
          if (typeof p.normalize === 'function') p.normalize();
        });
      };
      unwrapMarks(document.getElementById('noteEditorBody'));
      unwrapMarks(document.getElementById('noteMarkdownPreview'));
      if (state.notes && state.notes.find) {
        state.notes.find.matches = [];
        state.notes.find.activeIndex = -1;
      }
      updateNoteFindCountUi();
    }

    function applyNoteFindHighlightInDom(container, query, caseSensitive = false) {
      if (!container || !query) return [];
      const skipSelector = '[contenteditable="false"], [data-vnote-helper="1"], [data-vnote-hydrated="1"], vnote-image, vnote-audio2, vnote-audio, vnote-doc, vnote-divider, vnote-symbol, vnote-font, layout_height';
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node || !node.nodeValue) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest && parent.closest(skipSelector)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      const textNodes = [];
      let curNode;
      while ((curNode = walker.nextNode())) textNodes.push(curNode);

      const hits = [];
      for (const tNode of textNodes) {
        const ranges = findLiteralRanges(tNode.nodeValue, query, caseSensitive);
        if (!ranges.length) continue;
        let working = tNode;
        const nodeHits = [];
        for (let i = ranges.length - 1; i >= 0; i -= 1) {
          const r = ranges[i];
          const after = working.splitText(r.end);
          const mid = working.splitText(r.start);
          const mark = document.createElement('mark');
          mark.className = 'vnote-find-hit';
          mark.setAttribute('data-vnote-find', '1');
          mark.textContent = mid.nodeValue;
          working.parentNode.replaceChild(mark, mid);
          nodeHits.push(mark);
          void after;
        }
        nodeHits.reverse();
        hits.push(...nodeHits);
      }
      return hits;
    }

    function _syncActiveNoteFindMarker({ scroll = true, selectTextarea = false } = {}) {
      const f = state.notes && state.notes.find;
      if (!f) return;
      const isMd = state.notes.editorMode === 'markdown';
      if (isMd) {
        const preview = document.getElementById('noteMarkdownPreview');
        if (preview) {
          const hits = Array.from(preview.querySelectorAll('mark[data-vnote-find="1"]'));
          hits.forEach((el, i) => el.classList.toggle('active', i === f.activeIndex));
          if (scroll && f.activeIndex >= 0 && hits[f.activeIndex] && typeof hits[f.activeIndex].scrollIntoView === 'function') {
            hits[f.activeIndex].scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
        }
        if (selectTextarea && f.activeIndex >= 0 && f.matches[f.activeIndex]) {
          const mdInput = document.getElementById('noteMarkdownInput');
          const m = f.matches[f.activeIndex];
          if (mdInput && typeof mdInput.setSelectionRange === 'function') {
            try {
              mdInput.focus({ preventScroll: false });
              mdInput.setSelectionRange(m.start, m.end);
            } catch (_) {}
          }
        }
      } else {
        const matches = Array.isArray(f.matches) ? f.matches : [];
        matches.forEach((el, i) => {
          if (el && el.classList) el.classList.toggle('active', i === f.activeIndex);
        });
        const activeEl = f.activeIndex >= 0 ? matches[f.activeIndex] : null;
        if (scroll && activeEl && typeof activeEl.scrollIntoView === 'function') {
          activeEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
      }
      updateNoteFindCountUi();
    }

    function runNoteFind({ preserveIndex = false, scroll = true, selectTextarea = false, focusEditor = false } = {}) {
      const f = state.notes && state.notes.find;
      if (!f) return [];
      const findInp = document.getElementById('noteFindInput');
      if (findInp) f.query = findInp.value || '';
      const prevIdx = f.activeIndex;
      clearNoteFindHighlights();
      syncNoteFindReplaceReadonlyState();
      if (!f.query) {
        updateNoteFindCountUi();
        return [];
      }
      const isMd = state.notes.editorMode === 'markdown';
      if (isMd) {
        const mdInput = document.getElementById('noteMarkdownInput');
        const ranges = findLiteralRanges(mdInput ? mdInput.value : '', f.query, f.caseSensitive);
        f.matches = ranges;
        f.activeIndex = ranges.length
          ? (preserveIndex && prevIdx >= 0 ? Math.min(prevIdx, ranges.length - 1) : 0)
          : -1;
        renderNoteMarkdownPreview();
        _syncActiveNoteFindMarker({ scroll, selectTextarea: selectTextarea || focusEditor });
        return ranges;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor) return [];
      const hits = applyNoteFindHighlightInDom(editor, f.query, f.caseSensitive);
      f.matches = hits;
      f.activeIndex = hits.length
        ? (preserveIndex && prevIdx >= 0 ? Math.min(prevIdx, hits.length - 1) : 0)
        : -1;
      _syncActiveNoteFindMarker({ scroll });
      return hits;
    }

    function noteFindStep(delta = 1) {
      const f = state.notes && state.notes.find;
      if (!f) return;
      if (!f.open) {
        openNoteFindBar();
        return;
      }
      const findInp = document.getElementById('noteFindInput');
      const liveQuery = findInp ? (findInp.value || '') : f.query;
      if (liveQuery !== f.query || (!f.matches.length && liveQuery)) {
        runNoteFind({ preserveIndex: false, scroll: true, selectTextarea: state.notes.editorMode === 'markdown' });
        return;
      }
      const total = f.matches.length;
      if (!total) return;
      f.activeIndex = (f.activeIndex + delta + total) % total;
      _syncActiveNoteFindMarker({ scroll: true, selectTextarea: state.notes.editorMode === 'markdown' });
    }

    function openNoteFindBar({ focusReplace = false } = {}) {
      const cur = state.notes && state.notes.currentNote;
      if (cur && (cur.isHandwrite || Number(cur.type) === 100)) {
        showToast('手写笔记暂不支持内容查找与替换');
        return;
      }
      const bar = document.getElementById('noteFindBar');
      const findInp = document.getElementById('noteFindInput');
      const repInp = document.getElementById('noteReplaceInput');
      if (!bar || !findInp) return;

      // Capture current selection inside editor/textarea before moving focus
      let selectedText = '';
      if (state.notes.editorMode === 'markdown') {
        const mdInput = document.getElementById('noteMarkdownInput');
        if (mdInput && typeof mdInput.selectionStart === 'number' && mdInput.selectionEnd > mdInput.selectionStart) {
          selectedText = mdInput.value.slice(mdInput.selectionStart, mdInput.selectionEnd);
        }
      } else {
        const editor = document.getElementById('noteEditorBody');
        const sel = window.getSelection();
        if (editor && sel && sel.rangeCount && !sel.isCollapsed && editor.contains(sel.anchorNode)) {
          selectedText = sel.toString();
        }
      }
      if (selectedText && !/[\r\n]/.test(selectedText) && selectedText.length <= 120) {
        findInp.value = selectedText;
        state.notes.find.query = selectedText;
      }

      state.notes.find.open = true;
      bar.classList.add('open');
      syncNoteFindReplaceReadonlyState();
      if (findInp.value) {
        runNoteFind({ preserveIndex: true, scroll: true, selectTextarea: false });
      } else {
        updateNoteFindCountUi();
      }
      if (focusReplace && findInp.value && repInp && !repInp.disabled) {
        repInp.focus();
        if (typeof repInp.select === 'function') repInp.select();
      } else {
        findInp.focus();
        if (typeof findInp.select === 'function') findInp.select();
      }
    }

    function closeNoteFindBar() {
      const bar = document.getElementById('noteFindBar');
      if (bar) bar.classList.remove('open');
      if (state.notes && state.notes.find) {
        state.notes.find.open = false;
      }
      clearNoteFindHighlights();
    }

    function toggleNoteFindBar() {
      if (state.notes && state.notes.find && state.notes.find.open) closeNoteFindBar();
      else openNoteFindBar();
    }

    function toggleNoteFindCase() {
      if (!state.notes || !state.notes.find) return;
      state.notes.find.caseSensitive = !state.notes.find.caseSensitive;
      runNoteFind({ preserveIndex: false, scroll: true, selectTextarea: false });
    }

    function noteReplaceCurrent() {
      if (isNoteFindReplaceReadonly()) {
        showToast('当前笔记为只读，无法替换');
        return;
      }
      const f = state.notes && state.notes.find;
      if (!f || !f.open) return;
      const findInp = document.getElementById('noteFindInput');
      const repInp = document.getElementById('noteReplaceInput');
      const liveQuery = findInp ? (findInp.value || '') : '';
      const replaceText = repInp ? (repInp.value || '') : '';
      f.replaceText = replaceText;
      if (!liveQuery) return;
      if (liveQuery !== f.query || !f.matches.length) {
        runNoteFind({ preserveIndex: false, scroll: true, selectTextarea: false });
        if (!f.matches.length) return;
      }
      const idx = f.activeIndex >= 0 && f.activeIndex < f.matches.length ? f.activeIndex : 0;
      if (state.notes.editorMode === 'markdown') {
        const mdInput = document.getElementById('noteMarkdownInput');
        if (!mdInput) return;
        const m = f.matches[idx];
        const src = mdInput.value || '';
        mdInput.value = src.slice(0, m.start) + replaceText + src.slice(m.end);
        const afterPos = m.start + replaceText.length;
        const nextRanges = findLiteralRanges(mdInput.value, liveQuery, f.caseSensitive);
        f.matches = nextRanges;
        let nextIdx = nextRanges.findIndex((r) => r.start >= afterPos);
        if (nextIdx === -1 && nextRanges.length) nextIdx = 0;
        f.activeIndex = nextIdx;
        renderNoteMarkdownPreview();
        _syncActiveNoteFindMarker({ scroll: true, selectTextarea: false });
        updateNoteDirtyIndicator();
        return;
      }
      const mark = f.matches[idx];
      if (!mark || !mark.parentNode) return;
      const parent = mark.parentNode;
      parent.replaceChild(document.createTextNode(replaceText), mark);
      if (typeof parent.normalize === 'function') parent.normalize();
      f.matches.splice(idx, 1);
      if (f.matches.length) {
        f.activeIndex = idx >= f.matches.length ? 0 : idx;
      } else {
        f.activeIndex = -1;
      }
      _syncActiveNoteFindMarker({ scroll: true });
      updateNoteDirtyIndicator();
    }

    function noteReplaceAll() {
      if (isNoteFindReplaceReadonly()) {
        showToast('当前笔记为只读，无法替换');
        return;
      }
      const f = state.notes && state.notes.find;
      if (!f || !f.open) return;
      const findInp = document.getElementById('noteFindInput');
      const repInp = document.getElementById('noteReplaceInput');
      const liveQuery = findInp ? (findInp.value || '') : '';
      const replaceText = repInp ? (repInp.value || '') : '';
      f.replaceText = replaceText;
      if (!liveQuery) return;
      if (liveQuery !== f.query || !f.matches.length) {
        runNoteFind({ preserveIndex: false, scroll: false, selectTextarea: false });
      }
      const count = f.matches.length;
      if (!count) {
        showToast('未找到匹配内容');
        return;
      }
      if (state.notes.editorMode === 'markdown') {
        const mdInput = document.getElementById('noteMarkdownInput');
        if (!mdInput) return;
        const src = mdInput.value || '';
        const parts = [];
        let cursor = 0;
        for (const m of f.matches) {
          parts.push(src.slice(cursor, m.start));
          parts.push(replaceText);
          cursor = m.end;
        }
        parts.push(src.slice(cursor));
        mdInput.value = parts.join('');
        f.matches = [];
        f.activeIndex = -1;
        renderNoteMarkdownPreview();
        updateNoteFindCountUi();
        updateNoteDirtyIndicator();
        showToast(`已替换 ${count} 处`, '', null, 'success');
        return;
      }
      const editor = document.getElementById('noteEditorBody');
      const parents = new Set();
      for (const mark of f.matches) {
        if (!mark || !mark.parentNode) continue;
        parents.add(mark.parentNode);
        mark.parentNode.replaceChild(document.createTextNode(replaceText), mark);
      }
      parents.forEach((p) => { if (typeof p.normalize === 'function') p.normalize(); });
      if (editor && typeof editor.normalize === 'function') editor.normalize();
      f.matches = [];
      f.activeIndex = -1;
      updateNoteFindCountUi();
      updateNoteDirtyIndicator();
      showToast(`已替换 ${count} 处`, '', null, 'success');
    }

    function getCurrentNoteEditableSnapshot() {
      const cur = state.notes.currentNote;
      if (cur && (cur.isHandwrite || Number(cur.type) === 100 || cur.isLocked || Number(cur.encryptType) === 1)) {
        return null;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor || editor.getAttribute('contenteditable') === 'false') return null;
      const title = (document.getElementById('noteTitleInput')?.value || '').trim();
      const noteBookGuid = document.getElementById('noteBookSelect')?.value || '';
      const content = getActiveNoteVnoteHtml();
      return {
        guid: String(state.notes.selectedGuid || ''),
        title,
        noteBookGuid: String(noteBookGuid),
        content,
      };
    }

    function updateNoteDirtyIndicator() {
      const btn = document.getElementById('btnSaveNote');
      if (btn) btn.textContent = isCurrentNoteDirty() ? '保存同步 *' : '保存同步';
      updateNoteWordCount();
    }

    function captureNoteSavedSnapshot() {
      state.notes.savedSnapshot = getCurrentNoteEditableSnapshot();
      updateNoteDirtyIndicator();
    }

    function isCurrentNoteDirty() {
      const base = state.notes.savedSnapshot;
      if (!base) return false;
      const now = getCurrentNoteEditableSnapshot();
      if (!now) return false;
      return (
        now.guid !== base.guid ||
        now.title !== base.title ||
        now.noteBookGuid !== base.noteBookGuid ||
        now.content !== base.content
      );
    }

    let _noteUnsavedResolver = null;
    function guardNoteUnsaved(reasonText, proceedFn) {
      if (!isCurrentNoteDirty()) {
        if (typeof proceedFn === 'function') proceedFn();
        return;
      }
      const modal = document.getElementById('noteUnsavedModal');
      const desc = document.getElementById('noteUnsavedDesc');
      if (desc) {
        desc.textContent = `当前笔记有未保存的改动，${reasonText || '切换'}前是否先保存并同步到云端？`;
      }
      _noteUnsavedResolver = async (choice) => {
        if (choice === 'cancel') return;
        if (choice === 'save') {
          const ok = await saveCurrentNote();
          if (!ok) return;
        } else if (choice === 'discard') {
          state.notes.savedSnapshot = null;
          updateNoteDirtyIndicator();
        }
        if (typeof proceedFn === 'function') proceedFn();
      };
      if (modal) openModalEl(modal);
      else if (confirm('当前笔记有未保存的改动，是否先保存并同步？')) _noteUnsavedResolver('save');
      else _noteUnsavedResolver('discard');
    }

    function resolveNoteUnsavedModal(choice) {
      closeModalEl('noteUnsavedModal');
      const fn = _noteUnsavedResolver;
      _noteUnsavedResolver = null;
      if (typeof fn === 'function') fn(choice);
    }

    async function openNoteDetail(guid, { force = false } = {}) {
      if (!force && String(guid || '') !== String(state.notes.selectedGuid || '') && isCurrentNoteDirty()) {
        guardNoteUnsaved('切换其他笔记', () => openNoteDetail(guid, { force: true }));
        return;
      }
      state.notes.selectedGuid = guid;
      const detailSeq = (state.notes._detailSeq || 0) + 1;
      state.notes._detailSeq = detailSeq;
      clearNoteFindHighlights();
      renderNotesList();
      if (isDemoMode()) {
        const n = (state.notes.notes || []).find((x) => String(x.guid) === String(guid));
        if (!n) return;
        state.notes.currentNote = n;
        const tInp = document.getElementById('noteTitleInput');
        if (tInp) tInp.value = n.title || n.titleText || '';
        const sel = document.getElementById('noteBookSelect');
        if (sel) sel.value = !n.noteBookGuid || String(n.noteBookGuid) === '0' ? '' : String(n.noteBookGuid);
        showRichNoteEditor();
        const editor = document.getElementById('noteEditorBody');
        if (editor) {
          editor.innerHTML = hydrateNoteHtmlForEditor(String(n.content || '<p><br></p>'), n.guid || guid);
          editor.setAttribute('contenteditable', 'true');
        }
        syncNoteFindReplaceReadonlyState();
        if (state.notes.find && state.notes.find.open) {
          runNoteFind({ preserveIndex: false, scroll: false });
        }
        captureNoteSavedSnapshot();
        return;
      }
      try {
        const res = await api(`/api/notes/detail?guid=${encodeURIComponent(guid)}`);
        if (state.notes._detailSeq !== detailSeq) return;
        const n = res.note || {};
        state.notes.currentNote = n;
        document.getElementById('noteTitleInput').value = n.title || '';
        const sel = document.getElementById('noteBookSelect');
        if (sel && n.noteBookGuid !== undefined) {
          sel.value = !n.noteBookGuid || String(n.noteBookGuid) === '0' ? '' : String(n.noteBookGuid);
        }
        if (n.isHandwrite || Number(n.type) === 100) {
          state.notes.savedSnapshot = null;
          updateNoteDirtyIndicator();
          await renderHandwritingNote(n);
          if (state.notes._detailSeq !== detailSeq) return;
          return;
        }
        showRichNoteEditor();
        const editor = document.getElementById('noteEditorBody');
        if (editor) {
          const raw = String(n.content || n.text || '');
          editor.innerHTML = hydrateNoteHtmlForEditor(raw, n.guid || guid);
          if (n.isLocked || Number(n.encryptType) === 1) {
            editor.setAttribute('contenteditable', 'false');
          } else {
            editor.setAttribute('contenteditable', 'true');
          }
        }
        syncNoteFindReplaceReadonlyState();
        if (state.notes.find && state.notes.find.open) {
          runNoteFind({ preserveIndex: false, scroll: false });
        }
        captureNoteSavedSnapshot();
      } catch (err) {
        if (state.notes._detailSeq !== detailSeq) return;
        showToast(`读取笔记详情失败: ${err.message}`);
      }
    }

    function createNewNote({ force = false } = {}) {
      if (!force && isCurrentNoteDirty()) {
        guardNoteUnsaved('新建笔记', () => createNewNote({ force: true }));
        return;
      }
      state.notes._detailSeq = (state.notes._detailSeq || 0) + 1;
      state.notes.selectedGuid = '';
      state.notes.currentNote = null;
      state.notes.hdwData = null;
      clearNoteFindHighlights();
      showRichNoteEditor();
      document.getElementById('noteTitleInput').value = '';
      const sel = document.getElementById('noteBookSelect');
      const sb = state.notes.selectedBook;
      if (sel) {
        sel.value = sb && sb !== '__all__' && sb !== '__locked__' && sb !== '0' ? sb : '';
      }
      const editor = document.getElementById('noteEditorBody');
      if (editor) {
        editor.setAttribute('contenteditable', 'true');
        editor.innerHTML = '<p style="text-align:left;"><br class="vnote-empty-br" data-vnote-helper="1"></p>';
      }
      syncNoteFindReplaceReadonlyState();
      renderNotesList();
      captureNoteSavedSnapshot();
      document.getElementById('noteTitleInput').focus();
    }

    async function createNewNoteBook() {
      const name = await showInputModal({
        title: '新建笔记本',
        placeholder: '请输入笔记本名称',
        confirmText: '创建',
      });
      if (!name || !name.trim()) return;
      if (isDemoMode()) {
        const newBook = { guid: `demo-nb-${Date.now()}`, name: name.trim(), nameNew: name.trim(), count: 0 };
        state.notes.books = [...(state.notes.books || []), newBook];
        renderNoteBookList();
        showToast('演示模式：已新建模拟笔记本', '', null, 'success');
        return;
      }
      try {
        await api('/api/notes/notebook/create', 'POST', { name: name.trim() });
        await syncNotes();
      } catch (err) {
        showToast(`新建笔记本失败: ${err.message}`);
      }
    }

    async function openCurrentNoteInWindow() {
      if (isDemoMode()) {
        showToast('演示模式：模拟界面暂不支持独立窗口编辑', '', null, 'warn');
        return;
      }
      const guid = state.notes.selectedGuid || '';
      const title = (document.getElementById('noteTitleInput')?.value || '').trim();
      try {
        const res = await api('/api/notes/open-window', 'POST', { guid, title });
        if (res && res.native === false && res.url) {
          window.open(res.url, '_blank', 'width=920,height=740');
        }
      } catch (err) {
        showToast(`打开独立笔记窗口失败: ${err.message}`);
      }
    }

    async function saveCurrentNote() {
      const cur = state.notes.currentNote;
      if (cur && (cur.isHandwrite || Number(cur.type) === 100)) {
        showToast('手写笔记当前仅支持预览，请勿覆盖原始笔迹');
        return false;
      }
      const title = (document.getElementById('noteTitleInput').value || '').trim();
      const content = getActiveNoteVnoteHtml();
      const noteBookGuid = document.getElementById('noteBookSelect')?.value || '';
      if (isDemoMode()) {
        const now = Date.now();
        const plain = content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        let target = state.notes.selectedGuid
          ? (state.notes.notes || []).find((x) => String(x.guid) === String(state.notes.selectedGuid))
          : null;
        if (target) {
          target.title = title || '无标题笔记';
          target.titleText = target.title;
          target.content = content;
          target.previewText = plain.slice(0, 80);
          target.noteBookGuid = noteBookGuid || '0';
          target.updateTime = now;
          target.contentUpdateTime = now;
        } else {
          target = {
            guid: `demo-note-${now}`,
            title: title || '无标题笔记',
            titleText: title || '无标题笔记',
            content,
            previewText: plain.slice(0, 80),
            noteBookGuid: noteBookGuid || '0',
            isPinned: false,
            stickTop: 0,
            type: 0,
            encryptType: 0,
            isLocked: false,
            isHandwrite: false,
            createTime: now,
            updateTime: now,
            contentUpdateTime: now,
          };
          state.notes.notes = [target, ...(state.notes.notes || [])];
          state.notes.selectedGuid = target.guid;
        }
        state.notes.currentNote = target;
        state.notes.stats = { totalNotes: (state.notes.notes || []).length };
        captureNoteSavedSnapshot();
        renderNoteBookList();
        renderNotesList();
        showToast('演示模式：已保存至模拟笔记', '', null, 'success');
        return true;
      }
      try {
        const res = await api('/api/notes/save', 'POST', {
          guid: state.notes.selectedGuid || undefined,
          title,
          content,
          noteBookGuid,
        });
        if (res.note && res.note.guid) {
          state.notes.selectedGuid = res.note.guid;
          state.notes.currentNote = res.note;
        }
        captureNoteSavedSnapshot();
        showToast('笔记已保存并同步到云端');
        await syncNotes(true);
        return true;
      } catch (err) {
        showToast(`保存笔记失败: ${err.message}`);
        return false;
      }
    }

    async function deleteCurrentNote() {
      if (!state.notes.selectedGuid) return;
      if (!confirm('确认删除当前笔记并同步到云端？')) return;
      if (isDemoMode()) {
        const delId = String(state.notes.selectedGuid);
        state.notes.notes = (state.notes.notes || []).filter((x) => String(x.guid) !== delId);
        state.notes.stats = { totalNotes: (state.notes.notes || []).length };
        renderNoteBookList();
        renderNotesList();
        if (state.notes.notes[0]) await openNoteDetail(state.notes.notes[0].guid, { force: true });
        else createNewNote({ force: true });
        showToast('演示模式：已删除模拟笔记', '', null, 'success');
        return;
      }
      try {
        await api('/api/notes/delete', 'POST', { guids: [state.notes.selectedGuid] });
        createNewNote({ force: true });
        await syncNotes(true);
      } catch (err) {
        showToast(`删除笔记失败: ${err.message}`);
      }
    }

    function syncNoteContinuityButtons() {
      const active = (state.noteContinuity && state.noteContinuity.activeAction) || '';
      const cancelBtn = document.getElementById('btnNoteContCancel');
      const saveGraBtn = document.getElementById('btnNoteGraffitiSave');
      if (cancelBtn) cancelBtn.style.display = active ? 'inline-block' : 'none';
      if (saveGraBtn) saveGraBtn.style.display = active === 'takeGraffiti' ? 'inline-block' : 'none';
    }

    function insertNoteActionResultIntoEditor(action, res) {
      const mediaList = Array.isArray(res && res.media)
        ? res.media
        : (res && res.data && res.data.mediaUrl ? [{ url: res.data.mediaUrl }] : []);
      const docText = (res && res.docText) || (res && res.data && res.data.docText) || '';
      if (state.notes.editorMode === 'markdown') {
        const chunks = [];
        for (const m of mediaList) {
          const mediaUrl = m.url || (m.mediaId ? `/api/notes/media/${m.mediaId}` : '');
          if (!mediaUrl) continue;
          chunks.push(`![${m.fileName || action}](${mediaUrl})`);
        }
        if (docText) chunks.push(String(docText));
        if (!chunks.length) return false;
        noteMdInsertBlock(chunks.join('\n\n'));
        return true;
      }
      const editor = document.getElementById('noteEditorBody');
      if (!editor || (!mediaList.length && !docText)) return false;

      for (const m of mediaList) {
        const mediaUrl = m.url || (m.mediaId ? `/api/notes/media/${m.mediaId}` : '');
        if (!mediaUrl) continue;
        const p = document.createElement('p');
        p.setAttribute('style', 'text-align:left;');
        if (String(m.mimeType || '').startsWith('video/')) {
          const vid = document.createElement('video');
          vid.src = mediaUrl;
          vid.controls = true;
          vid.style.maxWidth = '100%';
          vid.style.borderRadius = '8px';
          p.appendChild(vid);
        } else {
          const img = document.createElement('img');
          img.src = mediaUrl;
          img.alt = m.fileName || action;
          img.style.maxWidth = '100%';
          img.style.borderRadius = '8px';
          img.style.cursor = 'zoom-in';
          img.setAttribute('data-note-img-src', mediaUrl);
          img.setAttribute('data-note-img-name', m.fileName || action);
          p.appendChild(img);
        }
        editor.appendChild(p);
      }
      if (docText) {
        const lines = String(docText).split(/\r?\n/);
        for (const line of lines) {
          const p = document.createElement('p');
          p.setAttribute('style', 'text-align:left;');
          if (line) p.textContent = line;
          else p.innerHTML = '<br class="vnote-empty-br" data-vnote-helper="1">';
          editor.appendChild(p);
        }
      }
      const trailingP = ensureNoteTrailingEditableParagraph(editor, true);
      placeCaretInNoteParagraph(editor, trailingP, false);
      updateNoteDirtyIndicator();
      return true;
    }

    async function triggerNoteAction(action) {
      if (isDemoMode()) {
        showToast('演示模式：模拟界面暂不调用真实设备/云端接口', '', null, 'warn');
        return;
      }
      const slot = document.getElementById('noteContSlotSelect')?.value || (state.connections && state.connections.activeSlot) || 'phone';
      const conn = state.connections && state.connections[slot];
      if (!conn || conn.status !== 'connected') {
        showToast('请先在连接中心连接手机或平板后再调用设备');
        return;
      }
      const st = document.getElementById('noteContStatus');
      const labelMap = { takePhoto: '拍照', takeDoc: '文档扫描', takeGraffiti: '手机涂鸦', takeAlbum: '设备相册' };
      const label = labelMap[action] || action;
      state.noteContinuity = { activeAction: action, slot };
      syncNoteContinuityButtons();
      if (st) st.textContent = `已向 ${slotName(slot)} 发送「${label}」请求，请在手机/平板端操作...`;
      try {
        const res = await api('/api/notes/take-action', 'POST', { slot, action, timeoutMs: 180000 });
        state.noteContinuity = { activeAction: '', slot };
        syncNoteContinuityButtons();
        if (res && res.cancelled) {
          if (st) st.textContent = `已取消「${label}」`;
          return;
        }
        if (st) st.textContent = `已完成设备采集 (${label})`;
        if (insertNoteActionResultIntoEditor(action, res)) {
          showToast('已从设备采集内容并插入笔记正文');
        } else {
          showToast('设备已完成操作，但未返回可插入的媒体或文本');
        }
      } catch (err) {
        state.noteContinuity = { activeAction: '', slot };
        syncNoteContinuityButtons();
        if (st) st.textContent = `连续互通失败: ${err.message}`;
        showToast(`设备调用失败: ${err.message}`);
      }
    }

    async function cancelNoteAction() {
      const cur = state.noteContinuity || {};
      const slot = cur.slot || document.getElementById('noteContSlotSelect')?.value || 'phone';
      const action = cur.activeAction || '';
      const st = document.getElementById('noteContStatus');
      state.noteContinuity = { activeAction: '', slot };
      syncNoteContinuityButtons();
      try {
        await api('/api/notes/cancel-action', 'POST', { slot, action });
        if (st) st.textContent = '已取消当前连续互通调用';
      } catch (err) {
        if (st) st.textContent = `取消失败: ${err.message}`;
      }
    }

    async function saveNoteGraffitiAction() {
      const slot = (state.noteContinuity && state.noteContinuity.slot) || document.getElementById('noteContSlotSelect')?.value || 'phone';
      const st = document.getElementById('noteContStatus');
      if (st) st.textContent = '正在请求手机端保存并回传涂鸦...';
      try {
        const res = await api('/api/notes/graffiti-save', 'POST', { slot, isSave: true });
        state.noteContinuity = { activeAction: '', slot };
        syncNoteContinuityButtons();
        if (insertNoteActionResultIntoEditor('takeGraffiti', res)) {
          if (st) st.textContent = '已保存并插入手机涂鸦';
          showToast('已保存涂鸦并插入笔记正文');
        }
      } catch (err) {
        if (st) st.textContent = `保存涂鸦失败: ${err.message}`;
        showToast(`保存涂鸦失败: ${err.message}`);
      }
    }

    function renderNoteRelayBanner(relay) {
      state.notes.relay = relay;
      const banner = document.getElementById('noteRelayBanner');
      if (!banner) return;
      if (isDemoMode() || !relay || relay.open === false || !relay.guid) {
        banner.classList.remove('on');
        return;
      }
      document.getElementById('noteRelayTitle').textContent = `📱 ${slotName(relay.slot)} 正在查看笔记${relay.title ? `: ${relay.title}` : ''}`;
      document.getElementById('noteRelaySub').textContent = `Note GUID: ${relay.guid} · 点击右侧在电脑接力打开`;
      banner.classList.add('on');
    }

    async function openRelayNote() {
      const relay = state.notes.relay;
      if (!relay || !relay.guid) return;
      openAppPage('notes');
      if (!state.notes.loaded) await syncNotes(true);
      await openNoteDetail(relay.guid);
    }

    /* ===== 日历同步 ===== */
    const CAL_PALETTE_16 = [
      '#3F92FF', '#7979D9', '#33C2CC', '#5BCC77',
      '#F6CF40', '#B0673C', '#FF9D58', '#F1657C',
      '#F8B2BE', '#FFCEAB', '#FAE28C', '#ADE5BB',
      '#99E1E5', '#9FC9FF', '#BCBCEC', '#D9AE8F',
    ];
    const CAL_NAME_MAP = {
      'local account': '个人',
      'local calendar': '个人',
      'vivo default': '工作',
      'vivo work': '工作',
      birthday: '生日',
      'vivo anniversary': '纪念日',
      'vivo days matter': '倒数日',
      assistant: 'Jovi 助手',
      bbknotes: '笔记',
    };

    state.calendar = {
      year: new Date().getFullYear(),
      month: new Date().getMonth(),
      selectedDate: '',
      view: 'month', // 'month' | 'week' | 'list'
      listScope: 'upcoming', // 'upcoming' | 'month' | 'all'
      weekStart: getSavedCalWeekStart(),
      showLunar: getSavedCalShowLunar(),
      searchQuery: '',
      calendars: [],
      events: [],
      hiddenCalendars: new Set(),
      loaded: false,
      lastSyncAt: null,
      editingGuid: '',
      editingCalendarId: '',
      weekScrollDone: false,
    };

    function fmtDateYmd(ts) {
      if (typeof ts === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ts)) return ts;
      const p = getDatePartsInCalTz(ts);
      if (!p) return '';
      return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
    }

    function parseYmdLocal(ymd) {
      if (!ymd || typeof ymd !== 'string') return null;
      const m = ymd.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (!m) return null;
      const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
      return Number.isNaN(d.getTime()) ? null : d;
    }

    state.calendar.selectedDate = fmtDateYmd(new Date());

    function getRelativeDayLabel(ymd, todayYmd = fmtDateYmd(new Date())) {
      const a = parseYmdLocal(ymd);
      const b = parseYmdLocal(todayYmd);
      if (!a || !b) return '';
      const diff = Math.round((a.getTime() - b.getTime()) / 86400000);
      if (diff === 0) return '今天';
      if (diff === 1) return '明天';
      if (diff === 2) return '后天';
      if (diff === -1) return '昨天';
      if (diff > 2 && diff <= 30) return `${diff}天后`;
      if (diff < -1 && diff >= -30) return `${-diff}天前`;
      return '';
    }

    function calColorHex(item) {
      if (!item) return '#4f8cff';
      if (item.colorHex && /^#[0-9a-fA-F]{6}$/.test(item.colorHex)) return item.colorHex;
      const idx = Number(item.colorIndex);
      if (Number.isInteger(idx) && idx >= 1 && idx <= CAL_PALETTE_16.length) return CAL_PALETTE_16[idx - 1];
      const num = Number(item.color);
      if (Number.isFinite(num) && String(item.color ?? '').trim() !== '') {
        return `#${((num | 0) >>> 0).toString(16).padStart(8, '0').slice(2)}`;
      }
      return '#4f8cff';
    }

    function calFriendlyName(item) {
      if (!item) return '个人';
      if (item.friendlyName) return item.friendlyName;
      const acc = String(item.accountName || '').trim().toLowerCase();
      if (acc && CAL_NAME_MAP[acc]) return CAL_NAME_MAP[acc];
      const disp = String(item.displayName || item.name || '').trim().toLowerCase();
      if (disp && CAL_NAME_MAP[disp]) return CAL_NAME_MAP[disp];
      return item.displayName || item.name || '个人';
    }

    // 农历、传统节日与二十四节气计算（带缓存）
    const _calSubCache = new Map();
    const _LUNAR_FMT = typeof Intl !== 'undefined'
      ? new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' })
      : null;
    const _LUNAR_CN_DAYS = ['初一','初二','初三','初四','初五','初六','初七','初八','初九','初十','十一','十二','十三','十四','十五','十六','十七','十八','十九','二十','廿一','廿二','廿三','廿四','廿五','廿六','廿七','廿八','廿九','三十'];
    const _SOLAR_TERMS = ['小寒','大寒','立春','雨水','惊蛰','春分','清明','谷雨','立夏','小满','芒种','夏至','小暑','大暑','立秋','处暑','白露','秋分','寒露','霜降','立冬','小雪','大雪','冬至'];
    const _TERM_C21 = [5.4055,20.12,3.87,18.73,5.63,20.646,4.81,20.1,5.52,21.04,5.678,21.37,7.108,22.83,7.5,23.13,7.646,23.042,8.318,23.438,7.438,22.36,7.18,21.94];
    const _TERM_C20 = [6.11,20.84,4.15,19.04,6.11,20.84,5.59,20.888,6.318,21.86,6.5,22.2,7.928,23.65,8.35,23.95,8.44,23.822,9.098,24.218,8.218,23.08,7.9,22.6];
    const _SOLAR_FEST = {
      '01-01': '元旦', '02-14': '情人节', '03-08': '妇女节', '03-12': '植树节',
      '05-01': '劳动节', '05-04': '青年节', '06-01': '儿童节', '07-01': '建党节',
      '08-01': '建军节', '09-10': '教师节', '10-01': '国庆节', '12-25': '圣诞节',
    };
    const _LUNAR_FEST = {
      '正月-1': '春节', '正月-15': '元宵', '二月-2': '龙抬头', '五月-5': '端午',
      '七月-7': '七夕', '七月-15': '中元', '八月-15': '中秋', '九月-9': '重阳',
      '腊月-8': '腊八', '腊月-23': '小年',
    };

    function getSolarTermForDate(year, month0, day) {
      if (year < 1900 || year > 2099) return '';
      const cArr = year >= 2000 ? _TERM_C21 : _TERM_C20;
      const y = year % 100;
      const idxA = month0 * 2;
      const idxB = month0 * 2 + 1;
      const calcDay = (idx) => {
        let d = Math.floor(y * 0.2422 + cArr[idx]) - Math.floor((y - 1) / 4);
        if (year === 2000 && idx < 4) d += 1;
        if (year === 2026 && idx === 16) d = 8; // 2026 白露 9/8
        if (year === 2026 && idx === 22) d = 7; // 2026 大雪 12/7
        return d;
      };
      if (day === calcDay(idxA)) return _SOLAR_TERMS[idxA];
      if (day === calcDay(idxB)) return _SOLAR_TERMS[idxB];
      return '';
    }

    function parseLunarParts(d) {
      if (!_LUNAR_FMT) return null;
      const raw = _LUNAR_FMT.format(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0));
      const m = raw.match(/^(闰?[^月]+月)(\d+)日?$/);
      if (!m) return null;
      let monthName = m[1];
      if (monthName === '十二月') monthName = '腊月';
      if (monthName === '一月') monthName = '正月';
      if (monthName === '闰十二月') monthName = '闰腊月';
      const dayNum = Number(m[2]);
      const dayText = _LUNAR_CN_DAYS[dayNum - 1] || `${dayNum}`;
      return { monthName, dayNum, dayText };
    }

    function getDaySubInfo(dateObj) {
      const ymd = fmtDateYmd(dateObj);
      if (!ymd) return { shortText: '', fullLunar: '', kind: 'lunar' };
      if (_calSubCache.has(ymd)) return _calSubCache.get(ymd);
      const mmdd = ymd.slice(5);
      const solarFest = _SOLAR_FEST[mmdd] || '';
      const term = getSolarTermForDate(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
      const lunar = parseLunarParts(dateObj);
      let lunarFest = '';
      if (lunar && !lunar.monthName.startsWith('闰')) {
        lunarFest = _LUNAR_FEST[`${lunar.monthName}-${lunar.dayNum}`] || '';
      }
      if (!lunarFest && lunar && lunar.monthName === '腊月' && lunar.dayNum >= 29) {
        const nextD = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate() + 1);
        const nextLunar = parseLunarParts(nextD);
        if (nextLunar && nextLunar.monthName === '正月' && nextLunar.dayNum === 1) {
          lunarFest = '除夕';
        }
      }
      const fullLunar = lunar ? `${lunar.monthName}${lunar.dayText}` : '';
      let shortText = '';
      let kind = 'lunar';
      if (lunarFest || solarFest) {
        shortText = lunarFest || solarFest;
        kind = 'fest';
      } else if (term) {
        shortText = term;
        kind = 'term';
      } else if (lunar) {
        shortText = lunar.dayNum === 1 ? lunar.monthName : lunar.dayText;
        kind = 'lunar';
      }
      const res = { shortText, fullLunar, solarFest, lunarFest, term, kind };
      _calSubCache.set(ymd, res);
      return res;
    }

    function formatCalRuleLabel(rule) {
      if (!rule) return '';
      const up = String(rule).toUpperCase();
      if (up.includes('FREQ=DAILY')) return '每天重复';
      if (up.includes('FREQ=WEEKLY')) return '每周重复';
      if (up.includes('FREQ=MONTHLY')) return '每月重复';
      if (up.includes('FREQ=YEARLY')) return '每年重复';
      return '重复日程';
    }

    function parseRruleString(ruleStr) {
      if (!ruleStr || typeof ruleStr !== 'string') return null;
      const out = {};
      for (const part of ruleStr.split(';')) {
        const eq = part.indexOf('=');
        if (eq > 0) out[part.slice(0, eq).trim().toUpperCase()] = part.slice(eq + 1).trim().toUpperCase();
      }
      if (!out.FREQ) return null;
      return {
        freq: out.FREQ,
        interval: Math.max(1, Number(out.INTERVAL) || 1),
        count: out.COUNT ? Math.max(1, Number(out.COUNT) || 1) : 0,
        untilMs: out.UNTIL ? parseIcsUntil(out.UNTIL) : 0,
        byDay: out.BYDAY ? out.BYDAY.split(',').map((s) => s.replace(/^[-+]?\d+/, '')) : [],
        byMonthDay: out.BYMONTHDAY ? out.BYMONTHDAY.split(',').map((s) => Number(s)).filter(Boolean) : [],
      };
    }

    function parseIcsUntil(str) {
      const m = String(str || '').match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
      if (!m) return 0;
      if (m[7] === 'Z') {
        return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 23), Number(m[5] || 59), Number(m[6] || 59));
      }
      return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 23), Number(m[5] || 59), Number(m[6] || 59)).getTime();
    }

    function parseIsoDurationMs(durStr, allDay) {
      if (!durStr) return allDay ? 86400000 - 1 : 3600000;
      const m = String(durStr).match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
      if (!m) return allDay ? 86400000 - 1 : 3600000;
      const w = Number(m[1] || 0);
      const d = Number(m[2] || 0);
      const h = Number(m[3] || 0);
      const min = Number(m[4] || 0);
      const s = Number(m[5] || 0);
      const total = (((w * 7 + d) * 86400) + (h * 3600) + (min * 60) + s) * 1000;
      return total > 0 ? total : (allDay ? 86400000 - 1 : 3600000);
    }

    function expandSingleSpanToDays(ev, occStartMs, occEndMs, rangeStartMs, rangeEndMs, addOcc) {
      const tz = getEffectiveCalTimeZone();
      const s = Number(occStartMs) || 0;
      let e = Number(occEndMs) || s;
      if (ev.allDay) {
        const endParts = getDatePartsInCalTz(e, tz);
        if (e > s && endParts && endParts.hour === 0 && endParts.minute === 0 && endParts.second === 0) {
          e -= 1;
        }
      }
      if (e < s) e = s;
      if (e < rangeStartMs || s > rangeEndMs) return;

      const clipStart = Math.max(s, rangeStartMs);
      const clipEnd = Math.min(e, rangeEndMs);
      const startYmd = fmtDateYmd(clipStart);
      const endYmd = fmtDateYmd(clipEnd);
      const startDate = parseYmdLocal(startYmd);
      const endDate = parseYmdLocal(endYmd);
      if (!startDate || !endDate) return;

      let cur = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate(), 0, 0, 0, 0);
      const endMidnight = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate(), 0, 0, 0, 0).getTime();

      let guard = 0;
      while (cur.getTime() <= endMidnight && guard < 62) {
        guard += 1;
        const ymd = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
        const dayStart = parseDatetimeLocalInCalTz(`${ymd}T00:00:00`, tz);
        const dayEnd = parseDatetimeLocalInCalTz(`${ymd}T23:59:59`, tz) + 999;
        const startMin = ev.allDay ? 0 : (s <= dayStart ? 0 : Math.floor((s - dayStart) / 60000));
        const endMin = ev.allDay ? 1440 : (e >= dayEnd ? 1440 : Math.max(startMin + 15, Math.ceil((e - dayStart) / 60000)));
        addOcc(ymd, {
          ...ev,
          _occYmd: ymd,
          _occStartMs: s,
          _occEndMs: e,
          _startMin: Math.max(0, Math.min(1410, startMin)),
          _endMin: Math.max(15, Math.min(1440, endMin)),
        });
        cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1, 0, 0, 0, 0);
      }
    }

    function expandCalendarEventsInRange(events, rangeStartMs, rangeEndMs) {
      const byDay = new Map();
      const seenKey = new Set();
      const addOcc = (ymd, occ) => {
        if (!ymd) return;
        const key = `${occ.guid || occ.id || occ.title}_${ymd}_${occ._occStartMs}`;
        if (seenKey.has(key)) return;
        seenKey.add(key);
        if (!byDay.has(ymd)) byDay.set(ymd, []);
        byDay.get(ymd).push(occ);
      };

      const DOW_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

      for (const ev of events || []) {
        const baseStart = Number(ev.dtStart) || 0;
        if (!baseStart) continue;
        const rule = ev.rule ? parseRruleString(ev.rule) : null;
        if (!rule) {
          const baseEnd = Number(ev.dtEnd) || (ev.allDay ? baseStart + 86400000 - 1 : baseStart + 3600000);
          expandSingleSpanToDays(ev, baseStart, baseEnd, rangeStartMs, rangeEndMs, addOcc);
          continue;
        }

        const durMs = ev.duration
          ? parseIsoDurationMs(ev.duration, ev.allDay)
          : (Number(ev.dtEnd) > baseStart ? Number(ev.dtEnd) - baseStart : (ev.allDay ? 86400000 - 1 : 3600000));
        const baseDate = new Date(baseStart);
        const h = baseDate.getHours(), m = baseDate.getMinutes(), sec = baseDate.getSeconds();
        const limitEnd = rule.untilMs ? Math.min(rangeEndMs, rule.untilMs) : rangeEndMs;
        if (baseStart > limitEnd) continue;

        let emitted = 0;
        let step = 0;
        const maxSteps = 500;

        if (rule.freq === 'DAILY') {
          if (baseStart < rangeStartMs) {
            const stepMs = rule.interval * 86400000;
            step = Math.max(0, Math.floor((rangeStartMs - baseStart - durMs) / stepMs));
            if (rule.count && step >= rule.count) continue;
            emitted = step;
          }
          while (step < maxSteps) {
            const curD = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + step * rule.interval, h, m, sec);
            const t = curD.getTime();
            if (t > limitEnd) break;
            emitted += 1;
            if (rule.count && emitted > rule.count) break;
            expandSingleSpanToDays(ev, t, t + durMs, rangeStartMs, rangeEndMs, addOcc);
            step += 1;
          }
        } else if (rule.freq === 'WEEKLY') {
          const daySet = new Set(rule.byDay.length ? rule.byDay : [DOW_CODES[baseDate.getDay()]]);
          let weekIdx = 0;
          if (baseStart < rangeStartMs) {
            const weekMs = rule.interval * 7 * 86400000;
            weekIdx = Math.max(0, Math.floor((rangeStartMs - baseStart - durMs) / weekMs));
          }
          const baseWeekSun = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() - baseDate.getDay(), h, m, sec);
          while (weekIdx < maxSteps) {
            const wStart = new Date(baseWeekSun.getFullYear(), baseWeekSun.getMonth(), baseWeekSun.getDate() + weekIdx * rule.interval * 7, h, m, sec);
            if (wStart.getTime() > limitEnd) break;
            for (let dOff = 0; dOff < 7; dOff += 1) {
              const cand = new Date(wStart.getFullYear(), wStart.getMonth(), wStart.getDate() + dOff, h, m, sec);
              const t = cand.getTime();
              if (t < baseStart || t > limitEnd) continue;
              if (!daySet.has(DOW_CODES[cand.getDay()])) continue;
              emitted += 1;
              if (rule.count && emitted > rule.count) break;
              expandSingleSpanToDays(ev, t, t + durMs, rangeStartMs, rangeEndMs, addOcc);
            }
            if (rule.count && emitted >= rule.count) break;
            weekIdx += 1;
          }
        } else if (rule.freq === 'MONTHLY') {
          const targetDay = rule.byMonthDay.length ? rule.byMonthDay[0] : baseDate.getDate();
          const startYm = baseDate.getFullYear() * 12 + baseDate.getMonth();
          const rStart = new Date(rangeStartMs);
          const rangeYm = rStart.getFullYear() * 12 + rStart.getMonth();
          let mStep = 0;
          if (rangeYm > startYm) {
            mStep = Math.max(0, Math.floor((rangeYm - startYm) / rule.interval) - 1);
            emitted = mStep;
          }
          while (mStep < maxSteps) {
            const targetMonthIdx = baseDate.getMonth() + mStep * rule.interval;
            const daysInTarget = new Date(baseDate.getFullYear(), targetMonthIdx + 1, 0).getDate();
            const dNum = targetDay > 0 ? Math.min(targetDay, daysInTarget) : Math.max(1, daysInTarget + targetDay + 1);
            const cand = new Date(baseDate.getFullYear(), targetMonthIdx, dNum, h, m, sec);
            const t = cand.getTime();
            if (t > limitEnd) break;
            if (t >= baseStart) {
              emitted += 1;
              if (rule.count && emitted > rule.count) break;
              expandSingleSpanToDays(ev, t, t + durMs, rangeStartMs, rangeEndMs, addOcc);
            }
            mStep += 1;
          }
        } else if (rule.freq === 'YEARLY') {
          const rStartY = new Date(rangeStartMs).getFullYear();
          let yStep = 0;
          if (rStartY > baseDate.getFullYear()) {
            yStep = Math.max(0, Math.floor((rStartY - baseDate.getFullYear()) / rule.interval) - 1);
            emitted = yStep;
          }
          while (yStep < 120) {
            const targetY = baseDate.getFullYear() + yStep * rule.interval;
            const daysInM = new Date(targetY, baseDate.getMonth() + 1, 0).getDate();
            const dNum = Math.min(baseDate.getDate(), daysInM);
            const cand = new Date(targetY, baseDate.getMonth(), dNum, h, m, sec);
            const t = cand.getTime();
            if (t > limitEnd) break;
            if (t >= baseStart) {
              emitted += 1;
              if (rule.count && emitted > rule.count) break;
              expandSingleSpanToDays(ev, t, t + durMs, rangeStartMs, rangeEndMs, addOcc);
            }
            yStep += 1;
          }
        }
      }

      for (const [, list] of byDay) {
        list.sort((a, b) => {
          if (Boolean(a.allDay) !== Boolean(b.allDay)) return a.allDay ? -1 : 1;
          return (a._startMin || 0) - (b._startMin || 0) || (a.dtStart || 0) - (b.dtStart || 0);
        });
      }
      return byDay;
    }

    async function syncCalendar(silent = false) {
      if (isDemoMode()) {
        if (!state.calendar.loaded || _demoRealAppBackup === null) {
          enterDemoAppMocks();
        } else {
          renderCalendarFilters();
          renderCalendar();
        }
        if (!silent) showToast('演示模式：已加载模拟日程', '', null, 'success');
        return;
      }
      const btn = document.getElementById('btnSyncCalendar');
      if (btn) { btn.disabled = true; btn.textContent = '同步中...'; }
      try {
        const res = await api('/api/calendar/sync', 'POST', {});
        state.calendar.calendars = res.calendars || [];
        state.calendar.events = res.events || [];
        state.calendar.loaded = true;
        state.calendar.lastSyncAt = res.lastSyncAt || new Date().toISOString();
        renderCalendarFilters();
        renderCalendar();
      } catch (err) {
        if (!silent) showToast(`日历同步失败: ${err.message}`);
        renderCalendar();
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '同步云端'; }
      }
    }

    function renderCalendarFilters() {
      const box = document.getElementById('calFilterChips');
      if (!box) return;
      const cals = state.calendar.calendars || [];
      if (!cals.length) {
        box.innerHTML = `<span class="hint" style="margin:0;">${state.calendar.loaded ? '暂无日历分类' : '同步云端后显示日历分类筛选'}</span>`;
        return;
      }
      box.innerHTML = cals.map((c) => {
        const id = String(c.guid || c.calendarId || c.id);
        const hidden = state.calendar.hiddenCalendars.has(id);
        const hex = calColorHex(c);
        const label = calFriendlyName(c);
        return `<button type="button" class="cal-filter-pill ${hidden ? 'is-hidden' : ''}" style="--cal-c:${escapeHtml(hex)};" onclick="toggleCalFilter('${escapeHtml(id)}')" title="${escapeHtml(c.displayName || label)}"><span class="cal-dot"></span><span>${escapeHtml(label)}</span></button>`;
      }).join('');
    }

    function toggleCalFilter(calId) {
      const key = String(calId);
      if (state.calendar.hiddenCalendars.has(key)) state.calendar.hiddenCalendars.delete(key);
      else state.calendar.hiddenCalendars.add(key);
      renderCalendarFilters();
      renderCalendar();
    }

    function triggerAnimClass(el, cls) {
      if (!el || !cls) return;
      el.classList.remove('cal-anim-enter', 'cal-anim-next', 'cal-anim-prev');
      void el.offsetWidth;
      el.classList.add(cls);
    }

    function triggerCalViewAnim(view, cls) {
      const idMap = { year: 'calYearView', month: 'calMonthView', week: 'calWeekView', list: 'calListView' };
      const targetId = idMap[view] || 'calMonthView';
      triggerAnimClass(document.getElementById(targetId), cls);
    }

    function setCalView(view) {
      const order = ['year', 'month', 'week', 'list'];
      if (!order.includes(view)) return;
      const prevIdx = order.indexOf(state.calendar.view);
      const nextIdx = order.indexOf(view);
      const changed = prevIdx !== nextIdx;
      state.calendar.view = view;
      renderCalendar();
      if (changed) {
        const cls = nextIdx > prevIdx ? 'cal-anim-next' : 'cal-anim-prev';
        triggerCalViewAnim(view, cls);
      }
    }

    function setCalListScope(scope, btn) {
      state.calendar.listScope = scope;
      document.querySelectorAll('#calListView .fm-tab').forEach((el) => el.classList.remove('active'));
      if (btn) btn.classList.add('active');
      renderCalendar();
    }

    function onCalSearchInput() {
      const inp = document.getElementById('calSearchInput');
      const clr = document.getElementById('calSearchClearBtn');
      state.calendar.searchQuery = (inp ? inp.value : '').trim();
      if (clr) clr.classList.toggle('on', Boolean(state.calendar.searchQuery));
      renderCalendar();
    }

    function clearCalSearch() {
      const inp = document.getElementById('calSearchInput');
      const clr = document.getElementById('calSearchClearBtn');
      if (inp) inp.value = '';
      if (clr) clr.classList.remove('on');
      state.calendar.searchQuery = '';
      renderCalendar();
    }

    function shiftCalPeriod(delta) {
      if (state.calendar.view === 'year') {
        state.calendar.year += delta;
      } else if (state.calendar.view === 'week') {
        const cur = parseYmdLocal(state.calendar.selectedDate) || new Date();
        const next = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + delta * 7);
        state.calendar.selectedDate = fmtDateYmd(next);
        state.calendar.year = next.getFullYear();
        state.calendar.month = next.getMonth();
      } else {
        const d = new Date(state.calendar.year, state.calendar.month + delta, 1);
        state.calendar.year = d.getFullYear();
        state.calendar.month = d.getMonth();
      }
      renderCalendar();
      triggerCalViewAnim(state.calendar.view, delta >= 0 ? 'cal-anim-next' : 'cal-anim-prev');
    }

    function shiftCalMonth(delta) { shiftCalPeriod(delta); }

    function jumpCalYearMonth() {
      const ySel = document.getElementById('calYearSelect');
      const mSel = document.getElementById('calMonthSelect');
      const y = Number(ySel && ySel.value);
      const m = state.calendar.view === 'year' ? state.calendar.month : Number(mSel && mSel.value);
      if (Number.isFinite(y) && Number.isFinite(m)) {
        state.calendar.year = y;
        state.calendar.month = m;
        const curDay = (parseYmdLocal(state.calendar.selectedDate) || new Date()).getDate();
        const maxDay = new Date(y, m + 1, 0).getDate();
        state.calendar.selectedDate = fmtDateYmd(new Date(y, m, Math.min(curDay, maxDay)));
        renderCalendar();
        triggerCalViewAnim(state.calendar.view, 'cal-anim-enter');
      }
    }

    function openCalYearMonth(year, month) {
      state.calendar.year = Number(year);
      state.calendar.month = Number(month);
      state.calendar.view = 'month';
      renderCalendar();
      triggerCalViewAnim('month', 'cal-anim-enter');
    }

    function resetCalToday() {
      const now = new Date();
      state.calendar.year = now.getFullYear();
      state.calendar.month = now.getMonth();
      state.calendar.selectedDate = fmtDateYmd(now);
      renderCalendar();
    }

    function selectCalDay(ymd) {
      state.calendar.selectedDate = ymd;
      const d = parseYmdLocal(ymd);
      if (d) {
        state.calendar.year = d.getFullYear();
        state.calendar.month = d.getMonth();
      }
      renderCalendar();
    }

    function getVisibleCalEvents(applySearch = true) {
      const q = applySearch ? String(state.calendar.searchQuery || '').trim().toLowerCase() : '';
      return (state.calendar.events || []).filter((e) => {
        const cid = String(e.calendarId || e.calendarGuid || '');
        if (cid && state.calendar.hiddenCalendars.has(cid)) return false;
        if (!q) return true;
        const hay = `${e.title || ''} ${e.location || ''} ${e.description || ''} ${calFriendlyName(e)}`.toLowerCase();
        return hay.includes(q);
      });
    }

    function syncCalToolbarControls() {
      const { view, year, month, selectedDate, loaded, events, lastSyncAt } = state.calendar;
      const yBtn = document.getElementById('calViewBtnYear');
      const mBtn = document.getElementById('calViewBtnMonth');
      const wBtn = document.getElementById('calViewBtnWeek');
      const lBtn = document.getElementById('calViewBtnList');
      if (yBtn) yBtn.classList.toggle('active', view === 'year');
      if (mBtn) mBtn.classList.toggle('active', view === 'month');
      if (wBtn) wBtn.classList.toggle('active', view === 'week');
      if (lBtn) lBtn.classList.toggle('active', view === 'list');
      syncCalViewIndicator();

      const yv = document.getElementById('calYearView');
      const mv = document.getElementById('calMonthView');
      const wv = document.getElementById('calWeekView');
      const lv = document.getElementById('calListView');
      if (yv) yv.style.display = view === 'year' ? '' : 'none';
      if (mv) mv.style.display = view === 'month' ? '' : 'none';
      if (wv) wv.style.display = view === 'week' ? '' : 'none';
      if (lv) lv.style.display = view === 'list' ? '' : 'none';

      const ySel = document.getElementById('calYearSelect');
      const mSel = document.getElementById('calMonthSelect');
      const pLbl = document.getElementById('calPeriodLabel');
      const showYSelect = view === 'year' || view === 'month' || (view === 'list' && state.calendar.listScope === 'month');
      const showMSelect = view === 'month' || (view === 'list' && state.calendar.listScope === 'month');

      if (ySel && ySel.options.length === 0) {
        const baseY = new Date().getFullYear();
        const opts = [];
        for (let y = baseY - 10; y <= baseY + 10; y += 1) opts.push(`<option value="${y}">${y} 年</option>`);
        ySel.innerHTML = opts.join('');
      }
      if (mSel && mSel.options.length === 0) {
        const opts = [];
        for (let m = 0; m < 12; m += 1) opts.push(`<option value="${m}">${m + 1} 月</option>`);
        mSel.innerHTML = opts.join('');
      }
      if (ySel) {
        if (!Array.from(ySel.options).some((o) => Number(o.value) === year)) {
          const opt = document.createElement('option');
          opt.value = String(year);
          opt.textContent = `${year} 年`;
          ySel.appendChild(opt);
        }
        ySel.value = String(year);
        ySel.style.display = showYSelect ? '' : 'none';
      }
      if (mSel) {
        mSel.value = String(month);
        mSel.style.display = showMSelect ? '' : 'none';
      }
      if (pLbl) {
        if (view === 'year') {
          pLbl.textContent = `${year} 年全年概览`;
          pLbl.style.display = '';
        } else if (view === 'week') {
          const ws = state.calendar.weekStart;
          const anchor = parseYmdLocal(selectedDate) || new Date();
          const diff = (anchor.getDay() - ws + 7) % 7;
          const wStart = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - diff);
          const wEnd = new Date(wStart.getFullYear(), wStart.getMonth(), wStart.getDate() + 6);
          const sameY = wStart.getFullYear() === wEnd.getFullYear();
          const sameM = sameY && wStart.getMonth() === wEnd.getMonth();
          pLbl.textContent = sameM
            ? `${wStart.getFullYear()} 年 ${wStart.getMonth() + 1} 月 ${wStart.getDate()}–${wEnd.getDate()} 日`
            : `${wStart.getFullYear()}年${wStart.getMonth() + 1}月${wStart.getDate()}日 – ${sameY ? '' : `${wEnd.getFullYear()}年`}${wEnd.getMonth() + 1}月${wEnd.getDate()}日`;
          pLbl.style.display = '';
        } else if (view === 'list' && state.calendar.listScope !== 'month') {
          pLbl.textContent = state.calendar.listScope === 'upcoming' ? '未来 90 天日程' : '全部日程';
          pLbl.style.display = '';
        } else {
          pLbl.style.display = 'none';
        }
      }

      const subEl = document.getElementById('calSyncSummary');
      if (subEl) {
        if (isDemoMode()) {
          subEl.textContent = `演示模式 · 模拟日程 · 共 ${(events || []).length} 条日程 · ${(state.calendar.calendars || []).length} 个日历源`;
        } else if (!loaded) {
          subEl.textContent = 'vivo 云端日程双向同步 · 多视图 · ICS 导出';
        } else {
          const tStr = lastSyncAt ? new Date(lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          subEl.textContent = `vivo 云端 · 共 ${(events || []).length} 条日程 · ${(state.calendar.calendars || []).length} 个日历源${tStr ? ` · 最近同步 ${tStr}` : ''}`;
        }
      }
    }

    function renderCalendar() {
      syncCalToolbarControls();
      const { view } = state.calendar;
      if (view === 'year') renderCalendarYear();
      else if (view === 'week') renderCalendarWeek();
      else if (view === 'list') renderCalendarList();
      else renderCalendarMonthGrid();
      renderCalendarAgenda();
    }

    function renderCalendarYear() {
      const gridEl = document.getElementById('calYearGrid');
      if (!gridEl) return;
      const { year, selectedDate, weekStart } = state.calendar;
      const now = new Date();
      const todayStr = fmtDateYmd(now);
      const yStart = new Date(year, 0, 1, 0, 0, 0, 0);
      const yEnd = new Date(year, 11, 31, 23, 59, 59, 999);
      const visibleEvents = getVisibleCalEvents(true);
      const byDay = expandCalendarEventsInRange(visibleEvents, yStart.getTime(), yEnd.getTime());
      const dowNames = weekStart === 1 ? ['一', '二', '三', '四', '五', '六', '日'] : ['日', '一', '二', '三', '四', '五', '六'];

      const monthCards = [];
      for (let m = 0; m < 12; m += 1) {
        const first = new Date(year, m, 1);
        const daysInMonth = new Date(year, m + 1, 0).getDate();
        const lead = (first.getDay() - weekStart + 7) % 7;
        let monthEventCount = 0;
        const dayCells = [];
        for (let b = 0; b < lead; b += 1) {
          dayCells.push('<div class="cal-year-day blank"></div>');
        }
        for (let d = 1; d <= daysInMonth; d += 1) {
          const cur = new Date(year, m, d);
          const ymd = fmtDateYmd(cur);
          const list = byDay.get(ymd) || [];
          monthEventCount += list.length;
          const dow = cur.getDay();
          const cls = ['cal-year-day'];
          if (dow === 0 || dow === 6) cls.push('weekend');
          if (ymd === todayStr) cls.push('today');
          else if (ymd === selectedDate) cls.push('selected');
          const dots = list.slice(0, 3).map((ev) => `<i style="--ev-color:${escapeHtml(calColorHex(ev))};"></i>`).join('');
          const titleTip = list.length ? `${ymd} · ${list.length} 条日程` : ymd;
          dayCells.push(`<div class="${cls.join(' ')}" title="${escapeHtml(titleTip)}" onclick="selectCalDay('${ymd}')" ondblclick="openCalYearMonth(${year}, ${m})"><span>${d}</span><span class="cal-year-dots">${dots}</span></div>`);
        }
        const isCurMonth = now.getFullYear() === year && now.getMonth() === m;
        monthCards.push(`
          <div class="cal-year-card${isCurMonth ? ' is-cur-month' : ''}">
            <div class="cal-year-card-head" onclick="openCalYearMonth(${year}, ${m})" title="进入 ${year} 年 ${m + 1} 月视图">
              <span class="cal-year-month-name">${m + 1} 月</span>
              <span class="cal-year-month-cnt">${monthEventCount ? `${monthEventCount} 项日程` : ''}</span>
            </div>
            <div class="cal-year-dow-row">${dowNames.map((n) => `<div class="cal-year-dow">${n}</div>`).join('')}</div>
            <div class="cal-year-days">${dayCells.join('')}</div>
          </div>
        `);
      }
      gridEl.innerHTML = monthCards.join('');
    }

    function renderCalendarMonth() {
      renderCalendar();
    }

    function renderCalendarMonthGrid() {
      const dowRow = document.getElementById('calDowRow');
      const gridEl = document.getElementById('calMonthGrid');
      if (!gridEl) return;
      const { year, month, selectedDate, weekStart, showLunar } = state.calendar;
      const dowLabels = weekStart === 1
        ? [['一', false], ['二', false], ['三', false], ['四', false], ['五', false], ['六', true], ['日', true]]
        : [['日', true], ['一', false], ['二', false], ['三', false], ['四', false], ['五', false], ['六', true]];
      if (dowRow) {
        dowRow.innerHTML = dowLabels.map(([lbl, wk]) => `<div class="cal-dow${wk ? ' weekend' : ''}">${lbl}</div>`).join('');
      }

      const first = new Date(year, month, 1);
      const startOffset = (first.getDay() - weekStart + 7) % 7;
      const startDate = new Date(year, month, 1 - startOffset);
      const endDate = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + 41, 23, 59, 59, 999);
      const todayStr = fmtDateYmd(new Date());
      const visibleEvents = getVisibleCalEvents(true);
      const byDay = expandCalendarEventsInRange(visibleEvents, startDate.getTime(), endDate.getTime());

      const cells = [];
      for (let i = 0; i < 42; i += 1) {
        const cur = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
        const ymd = fmtDateYmd(cur);
        const dow = cur.getDay();
        const cls = ['cal-cell'];
        if (cur.getMonth() !== month) cls.push('other');
        if (dow === 0 || dow === 6) cls.push('weekend');
        if (ymd === todayStr) cls.push('today');
        if (ymd === selectedDate) cls.push('selected');

        const sub = showLunar ? getDaySubInfo(cur) : { shortText: '', kind: 'lunar' };
        const lunarHtml = showLunar && sub.shortText
          ? `<span class="cal-lunar ${sub.kind === 'fest' ? 'fest' : sub.kind === 'term' ? 'term' : ''}" title="${escapeHtml(sub.fullLunar || sub.shortText)}">${escapeHtml(sub.shortText)}</span>`
          : '';

        const list = byDay.get(ymd) || [];
        const maxShow = 2;
        const pills = list.slice(0, maxShow).map((ev) => {
          const hex = calColorHex(ev);
          const timePrefix = ev.allDay ? '' : `${new Date(ev.dtStart).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} `;
          return `<div class="cal-ev-pill${ev.allDay ? ' is-allday' : ''}" style="--ev-color:${escapeHtml(hex)};" title="${escapeHtml(`${timePrefix}${ev.title || '(无主题)'}`)}">${escapeHtml(`${timePrefix}${ev.title || '(无主题)'}`)}</div>`;
        }).join('');
        const more = list.length > maxShow ? `<div class="cal-ev-more">+${list.length - maxShow} 项</div>` : '';

        cells.push(`
          <div class="${cls.join(' ')}" onclick="selectCalDay('${ymd}')" ondblclick="openCalEventModal('', '${ymd}')">
            <div class="cal-cell-head">
              <span class="cal-day">${cur.getDate()}</span>
              ${lunarHtml}
            </div>
            <div class="cal-ev-list">${pills}${more}</div>
          </div>
        `);
      }
      gridEl.innerHTML = cells.join('');
    }

    function layoutWeekTimedEvents(timedEvents) {
      if (!timedEvents.length) return [];
      const sorted = [...timedEvents].sort((a, b) => a._startMin - b._startMin || b._endMin - a._endMin);
      const placed = [];
      let cluster = [];
      let clusterEnd = -1;

      const flushCluster = () => {
        if (!cluster.length) return;
        const colEnds = [];
        for (const item of cluster) {
          let c = colEnds.findIndex((endM) => endM <= item._startMin);
          if (c < 0) {
            c = colEnds.length;
            colEnds.push(item._endMin);
          } else {
            colEnds[c] = item._endMin;
          }
          item._col = c;
        }
        const total = Math.max(1, colEnds.length);
        for (const item of cluster) {
          item._totalCols = total;
          placed.push(item);
        }
        cluster = [];
        clusterEnd = -1;
      };

      for (const item of sorted) {
        const cloned = { ...item };
        if (cluster.length && cloned._startMin >= clusterEnd) {
          flushCluster();
        }
        cluster.push(cloned);
        clusterEnd = Math.max(clusterEnd, cloned._endMin);
      }
      flushCluster();
      return placed;
    }

    function renderCalendarWeek() {
      const box = document.getElementById('calWeekContainer');
      if (!box) return;
      const { selectedDate, weekStart, showLunar } = state.calendar;
      const anchor = parseYmdLocal(selectedDate) || new Date();
      const diff = (anchor.getDay() - weekStart + 7) % 7;
      const wStart = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - diff, 0, 0, 0, 0);
      const wEnd = new Date(wStart.getFullYear(), wStart.getMonth(), wStart.getDate() + 6, 23, 59, 59, 999);
      const todayStr = fmtDateYmd(new Date());
      const byDay = expandCalendarEventsInRange(getVisibleCalEvents(true), wStart.getTime(), wEnd.getTime());

      const days = [];
      for (let i = 0; i < 7; i += 1) {
        const d = new Date(wStart.getFullYear(), wStart.getMonth(), wStart.getDate() + i);
        days.push({ d, ymd: fmtDateYmd(d) });
      }
      const dowNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

      const headHtml = `
        <div class="cal-week-head">
          <div class="cal-week-corner">${escapeHtml(getCalTimeZoneOffsetLabel(getEffectiveCalTimeZone()))}</div>
          ${days.map(({ d, ymd }) => {
            const sub = showLunar ? getDaySubInfo(d) : { shortText: '', kind: 'lunar' };
            const cls = ['cal-week-dayhead'];
            if (ymd === todayStr) cls.push('today');
            if (ymd === selectedDate) cls.push('selected');
            return `
              <div class="${cls.join(' ')}" onclick="selectCalDay('${ymd}')">
                <div class="w-dow">${dowNames[d.getDay()]}</div>
                <div class="w-num">${d.getDate()}</div>
                ${showLunar && sub.shortText ? `<div class="w-lunar ${sub.kind === 'fest' ? 'fest' : sub.kind === 'term' ? 'term' : ''}">${escapeHtml(sub.shortText)}</div>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      `;

      const allDayHtml = `
        <div class="cal-week-allday">
          <div class="cal-week-corner">全天</div>
          ${days.map(({ ymd }) => {
            const list = (byDay.get(ymd) || []).filter((e) => e.allDay);
            const pills = list.slice(0, 3).map((ev) => {
              const hex = calColorHex(ev);
              return `<div class="cal-ev-pill is-allday" style="--ev-color:${escapeHtml(hex)};" onclick="event.stopPropagation(); openCalEventModal('${escapeHtml(ev.guid || ev.id)}')" title="${escapeHtml(ev.title || '(无主题)')}">${escapeHtml(ev.title || '(无主题)')}</div>`;
            }).join('');
            const more = list.length > 3 ? `<div class="cal-ev-more">+${list.length - 3}</div>` : '';
            return `<div class="cal-week-allday-cell" onclick="selectCalDay('${ymd}')" ondblclick="openCalEventModal('', '${ymd}')">${pills}${more}</div>`;
          }).join('')}
        </div>
      `;

      const hoursHtml = Array.from({ length: 24 }, (_, hr) => `<div class="cal-week-hour-lbl">${String(hr).padStart(2, '0')}:00</div>`).join('');
      const nowParts = getDatePartsInCalTz(Date.now()) || { hour: 9, minute: 0 };
      const nowMin = nowParts.hour * 60 + nowParts.minute;

      const colsHtml = days.map(({ ymd }) => {
        const timed = (byDay.get(ymd) || []).filter((e) => !e.allDay);
        const laid = layoutWeekTimedEvents(timed);
        const evHtml = laid.map((ev) => {
          const topPx = (ev._startMin / 60) * 48;
          const heightPx = Math.max(20, ((ev._endMin - ev._startMin) / 60) * 48 - 2);
          const leftPct = (ev._col / ev._totalCols) * 100;
          const widthPct = (100 / ev._totalCols);
          const hex = calColorHex(ev);
          const tStr = fmtCalTimeHm(ev._occStartMs || ev.dtStart);
          return `
            <div class="cal-week-ev" style="top:${topPx.toFixed(1)}px; height:${heightPx.toFixed(1)}px; left:calc(${leftPct.toFixed(2)}% + 2px); width:calc(${widthPct.toFixed(2)}% - 4px); --ev-color:${escapeHtml(hex)};"
              onclick="event.stopPropagation(); selectCalDay('${ymd}'); openCalEventModal('${escapeHtml(ev.guid || ev.id)}')"
              title="${escapeHtml(`${tStr} ${ev.title || '(无主题)'}`)}">
              <div class="cal-week-ev-title">${escapeHtml(ev.title || '(无主题)')}</div>
              ${heightPx >= 34 ? `<div class="cal-week-ev-time">${escapeHtml(tStr)}${ev.location ? ` · ${escapeHtml(ev.location)}` : ''}</div>` : ''}
            </div>
          `;
        }).join('');
        const nowLine = ymd === todayStr ? `<div class="cal-now-line" style="top:${((nowMin / 60) * 48).toFixed(1)}px;"></div>` : '';
        return `<div class="cal-week-col${ymd === selectedDate ? ' selected' : ''}" onclick="onWeekColClick(event, '${ymd}')">${nowLine}${evHtml}</div>`;
      }).join('');

      box.innerHTML = `
        <div class="cal-week-wrap">
          ${headHtml}
          ${allDayHtml}
          <div id="calWeekScroll" class="cal-week-scroll">
            <div class="cal-week-body">
              <div class="cal-week-hours">${hoursHtml}</div>
              ${colsHtml}
            </div>
          </div>
        </div>
      `;

      const sc = document.getElementById('calWeekScroll');
      if (sc && !state.calendar.weekScrollDone) {
        const targetHour = Math.max(0, Math.min(18, (nowParts ? nowParts.hour : new Date().getHours()) - 2));
        sc.scrollTop = (targetHour || 8) * 48;
        state.calendar.weekScrollDone = true;
      }
    }

    function onWeekColClick(e, ymd) {
      if (e.target && e.target.closest && e.target.closest('.cal-week-ev')) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const y = Math.max(0, e.clientY - rect.top);
      const hour = Math.max(0, Math.min(23, Math.floor(y / 48)));
      selectCalDay(ymd);
      openCalEventModal('', ymd, hour);
    }

    function renderCalendarList() {
      const box = document.getElementById('calListContainer');
      const countEl = document.getElementById('calListCount');
      if (!box) return;
      const { listScope, year, month, showLunar } = state.calendar;
      const todayStr = fmtDateYmd(new Date());
      const nowDay = parseYmdLocal(todayStr) || new Date();
      const vis = getVisibleCalEvents(true);

      let rangeStart, rangeEnd;
      if (listScope === 'month') {
        rangeStart = new Date(year, month, 1, 0, 0, 0, 0).getTime();
        rangeEnd = new Date(year, month + 1, 0, 23, 59, 59, 999).getTime();
      } else if (listScope === 'upcoming') {
        rangeStart = nowDay.getTime();
        rangeEnd = new Date(nowDay.getFullYear(), nowDay.getMonth(), nowDay.getDate() + 90, 23, 59, 59, 999).getTime();
      } else {
        rangeStart = new Date(nowDay.getFullYear() - 2, 0, 1, 0, 0, 0, 0).getTime();
        rangeEnd = new Date(nowDay.getFullYear() + 2, 11, 31, 23, 59, 59, 999).getTime();
      }

      const byDay = expandCalendarEventsInRange(vis, rangeStart, rangeEnd);
      const dayKeys = Array.from(byDay.keys()).sort((a, b) => (listScope === 'all' ? b.localeCompare(a) : a.localeCompare(b)));
      const totalOcc = dayKeys.reduce((acc, k) => acc + (byDay.get(k) || []).length, 0);
      if (countEl) countEl.textContent = `共 ${totalOcc} 项（${dayKeys.length} 天）`;

      if (!dayKeys.length) {
        const emptyMsg = !state.calendar.loaded
          ? '点击右上角「同步云端」拉取手机日程'
          : (state.calendar.searchQuery ? '未找到匹配的日程' : (listScope === 'upcoming' ? '未来 90 天暂无日程，可切换「全部日程」查看历史记录' : '当前范围内暂无日程'));
        box.innerHTML = `<div class="empty">${emptyMsg}</div>`;
        return;
      }

      const dowNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      box.innerHTML = dayKeys.slice(0, 120).map((ymd) => {
        const d = parseYmdLocal(ymd) || new Date();
        const sub = showLunar ? getDaySubInfo(d) : { fullLunar: '', shortText: '', kind: 'lunar' };
        const rel = getRelativeDayLabel(ymd, todayStr);
        const list = byDay.get(ymd) || [];
        return `
          <div class="cal-list-group">
            <div class="cal-list-group-head" onclick="selectCalDay('${ymd}')">
              <div class="cal-list-group-date">
                <span>${escapeHtml(ymd)}</span>
                <span class="hint" style="margin:0;">${dowNames[d.getDay()]}</span>
                ${rel ? `<span class="tag ${rel === '今天' ? 'ok' : ''}">${escapeHtml(rel)}</span>` : ''}
                ${showLunar && (sub.shortText || sub.fullLunar) ? `<span class="hint" style="margin:0;">${escapeHtml(sub.kind !== 'lunar' ? `${sub.shortText} · ${sub.fullLunar}` : sub.fullLunar)}</span>` : ''}
              </div>
              <span class="hint" style="margin:0;">${list.length} 项</span>
            </div>
            ${list.map((ev) => {
              const hex = calColorHex(ev);
              const tStr = ev.allDay ? '全天' : `${fmtCalTimeHm(ev._occStartMs || ev.dtStart)}–${fmtCalTimeHm(ev._occEndMs || ev.dtEnd || ev.dtStart)}`;
              const repLbl = formatCalRuleLabel(ev.rule);
              return `
                <div class="cal-list-row" style="--ev-color:${escapeHtml(hex)};" onclick="selectCalDay('${ymd}'); openCalEventModal('${escapeHtml(ev.guid || ev.id)}')">
                  <div class="cal-list-time">${escapeHtml(tStr)}</div>
                  <div style="min-width:0;">
                    <div class="cal-list-title">${escapeHtml(ev.title || '(无主题)')}</div>
                    <div class="cal-list-sub">
                      ${escapeHtml(calFriendlyName(ev))}
                      ${repLbl ? ` · ${escapeHtml(repLbl)}` : ''}
                      ${ev.location ? ` · 📍 ${escapeHtml(ev.location)}` : ''}
                    </div>
                  </div>
                  <div class="row" style="gap:4px;">
                    <button class="sm text" onclick="event.stopPropagation(); openCalEventModal('${escapeHtml(ev.guid || ev.id)}')">编辑</button>
                    <button class="sm text" style="color:var(--md-error);" onclick="event.stopPropagation(); deleteCalEvent('${escapeHtml(ev.guid || ev.id)}')">删除</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      }).join('');
    }

    function renderCalCardHtml(ev) {
      const hex = calColorHex(ev);
      const srcName = calFriendlyName(ev);
      const st = ev.allDay
        ? '全天'
        : `${fmtCalTimeHm(ev._occStartMs || ev.dtStart)} - ${fmtCalTimeHm(ev._occEndMs || ev.dtEnd || ev.dtStart)}`;
      const rep = formatCalRuleLabel(ev.rule);
      const guid = escapeHtml(ev.guid || ev.id || '');
      let countdownBadge = '';
      if (String(ev.displayName || '').toLowerCase() === 'vivo days matter' || String(ev.accountName || '').toLowerCase() === 'vivo days matter') {
        const diffDays = Math.round(((parseYmdLocal(fmtDateYmd(ev.dtStart))?.getTime() || 0) - (parseYmdLocal(fmtDateYmd(new Date()))?.getTime() || 0)) / 86400000);
        countdownBadge = diffDays === 0 ? ' · 今天' : (diffDays > 0 ? ` · 还有 ${diffDays} 天` : ` · 已过去 ${-diffDays} 天`);
      }
      return `
        <div class="cal-agenda-card" style="--ev-color:${escapeHtml(hex)};">
          <div class="cal-agenda-head">
            <div class="device-name" style="min-width:0; flex:1;">${escapeHtml(ev.title || '(无主题)')}</div>
            <span class="cal-source-badge" style="--ev-color:${escapeHtml(hex)};"><i></i>${escapeHtml(srcName)}</span>
          </div>
          <div class="device-meta">
            ${escapeHtml(st)}${rep ? ` · 🔁 ${escapeHtml(rep)}` : ''}${escapeHtml(countdownBadge)}${ev.location ? ` · 📍 ${escapeHtml(ev.location)}` : ''}
          </div>
          ${ev.description ? `<div class="cal-agenda-desc">${escapeHtml(ev.description)}</div>` : ''}
          <div class="row" style="justify-content:flex-end; gap:6px; margin-top:2px;">
            <button class="sm" onclick="openCalEventModal('${guid}')">编辑</button>
            <button class="sm danger" onclick="deleteCalEvent('${guid}')">删除</button>
          </div>
        </div>
      `;
    }

    function renderCalendarAgenda() {
      const title = document.getElementById('calSelectedDayTitle');
      const subEl = document.getElementById('calSelectedDaySub');
      const box = document.getElementById('calAgendaList');
      const { selectedDate, searchQuery, showLunar } = state.calendar;
      const selD = parseYmdLocal(selectedDate) || new Date();
      const dowNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      const todayStr = fmtDateYmd(new Date());
      const rel = getRelativeDayLabel(selectedDate, todayStr);
      const sub = showLunar ? getDaySubInfo(selD) : { fullLunar: '', shortText: '', kind: 'lunar' };

      if (searchQuery) {
        const matches = getVisibleCalEvents(true).sort((a, b) => Number(b.dtStart || 0) - Number(a.dtStart || 0));
        if (title) title.textContent = `搜索结果 (${matches.length})`;
        if (subEl) subEl.textContent = `关键词：“${searchQuery}”`;
        if (!box) return;
        if (!matches.length) {
          box.innerHTML = `<div class="empty">没有匹配「${escapeHtml(searchQuery)}」的日程</div>`;
          return;
        }
        box.innerHTML = matches.slice(0, 40).map((ev) => {
          const ymd = fmtDateYmd(ev.dtStart);
          const hex = calColorHex(ev);
          return `
            <div class="cal-recent-item" style="--ev-color:${escapeHtml(hex)};" onclick="selectCalDay('${escapeHtml(ymd)}')">
              <div style="min-width:0; flex:1;">
                <div class="cal-recent-title">${escapeHtml(ev.title || '(无主题)')}</div>
                <div class="cal-recent-meta">${escapeHtml(ymd)} · ${escapeHtml(calFriendlyName(ev))}${ev.location ? ` · 📍 ${escapeHtml(ev.location)}` : ''}</div>
              </div>
              <button class="sm text" onclick="event.stopPropagation(); openCalEventModal('${escapeHtml(ev.guid || ev.id)}')">编辑</button>
            </div>
          `;
        }).join('');
        return;
      }

      const dayStartMs = selD.getTime();
      const dayEndMs = dayStartMs + 86400000 - 1;
      const byDay = expandCalendarEventsInRange(getVisibleCalEvents(false), dayStartMs, dayEndMs);
      const dayEvents = byDay.get(selectedDate) || [];

      if (title) title.textContent = `${selectedDate} 日程 (${dayEvents.length})`;
      if (subEl) {
        const parts = [dowNames[selD.getDay()]];
        if (rel) parts.push(rel);
        if (showLunar && sub.fullLunar) parts.push(`农历${sub.fullLunar}`);
        if (showLunar && sub.kind !== 'lunar' && sub.shortText) parts.push(sub.shortText);
        subEl.textContent = parts.join(' · ');
      }
      if (!box) return;

      if (!dayEvents.length) {
        const allVis = getVisibleCalEvents(false);
        if (!allVis.length) {
          box.innerHTML = `<div class="empty">${state.calendar.loaded ? '当前账号云端暂无日程记录' : '点击右上角「同步云端」拉取手机日程'}</div>`;
          return;
        }
        const nowMs = Date.now();
        const upcoming = allVis.filter((e) => Number(e.dtStart || 0) >= dayStartMs).sort((a, b) => Number(a.dtStart) - Number(b.dtStart)).slice(0, 6);
        const recent = upcoming.length
          ? upcoming
          : [...allVis].sort((a, b) => Number(b.dtStart || 0) - Number(a.dtStart || 0)).slice(0, 8);
        const hintLabel = upcoming.length ? '当日暂无日程 · 近期即将到来：' : `当日暂无日程 · 共 ${allVis.length} 条，点击最近日程跳转：`;
        box.innerHTML = `<div class="hint" style="margin:0 0 6px;">${hintLabel}</div>` + recent.map((ev) => {
          const ymd = fmtDateYmd(ev.dtStart);
          const r = getRelativeDayLabel(ymd, todayStr);
          const hex = calColorHex(ev);
          const tStr = ev.allDay ? '全天' : new Date(ev.dtStart).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          return `
            <div class="cal-recent-item" style="--ev-color:${escapeHtml(hex)};" onclick="selectCalDay('${escapeHtml(ymd)}')">
              <div style="min-width:0; flex:1;">
                <div class="cal-recent-title">${escapeHtml(ev.title || '(无主题)')}</div>
                <div class="cal-recent-meta">${escapeHtml(ymd)}${r ? ` (${escapeHtml(r)})` : ''} · ${escapeHtml(tStr)} · ${escapeHtml(calFriendlyName(ev))}</div>
              </div>
              <button class="sm text">查看</button>
            </div>
          `;
        }).join('');
        return;
      }

      box.innerHTML = dayEvents.map((ev) => renderCalCardHtml(ev)).join('');
    }

    function toDatetimeLocal(ts) {
      const p = getDatePartsInCalTz(Number(ts) || Date.now());
      const pad = (n) => String(n).padStart(2, '0');
      if (!p) return '';
      return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
    }

    function onCalAllDayToggle() {
      const checked = document.getElementById('calInputAllDay')?.checked;
      const sInp = document.getElementById('calInputStart');
      const eInp = document.getElementById('calInputEnd');
      if (!sInp || !eInp) return;
      const sDay = (sInp.value || state.calendar.selectedDate || fmtDateYmd(new Date())).slice(0, 10);
      const eDay = (eInp.value || sDay).slice(0, 10);
      if (checked) {
        sInp.value = `${sDay}T00:00`;
        eInp.value = `${eDay < sDay ? sDay : eDay}T23:59`;
      } else if (sInp.value.endsWith('T00:00') && eInp.value.endsWith('T23:59')) {
        sInp.value = `${sDay}T09:00`;
        eInp.value = `${sDay}T10:00`;
      }
    }

    function openCalEventModal(guid = '', presetYmd = '', presetHour = null) {
      state.calendar.editingGuid = guid ? String(guid) : '';
      const ev = guid ? (state.calendar.events || []).find((x) => String(x.guid || x.id) === String(guid)) : null;
      const cals = state.calendar.calendars || [];
      const calSel = document.getElementById('calInputCalendar');
      const defaultCal = cals.find((c) => String(c.accountName || '').toLowerCase() === 'local account' || String(c.displayName || '').toLowerCase() === 'local calendar') || cals[0];
      const targetCalId = ev ? String(ev.calendarId || '') : (defaultCal ? String(defaultCal.guid || defaultCal.id || '') : '');
      state.calendar.editingCalendarId = targetCalId;

      if (calSel) {
        if (cals.length) {
          calSel.innerHTML = cals.map((c) => {
            const id = String(c.guid || c.calendarId || c.id || '');
            return `<option value="${escapeHtml(id)}">${escapeHtml(calFriendlyName(c))}</option>`;
          }).join('');
          if (targetCalId && Array.from(calSel.options).some((o) => o.value === targetCalId)) {
            calSel.value = targetCalId;
          }
          calSel.disabled = false;
        } else {
          calSel.innerHTML = '<option value="">个人（默认）</option>';
          calSel.disabled = true;
        }
      }

      const ruleSel = document.getElementById('calInputRule');
      if (ruleSel) {
        Array.from(ruleSel.querySelectorAll('option[data-custom="1"]')).forEach((o) => o.remove());
        const rVal = ev && ev.rule ? String(ev.rule).trim() : '';
        if (rVal && !Array.from(ruleSel.options).some((o) => o.value === rVal)) {
          const opt = document.createElement('option');
          opt.value = rVal;
          opt.textContent = `${formatCalRuleLabel(rVal)} (${rVal})`;
          opt.setAttribute('data-custom', '1');
          ruleSel.appendChild(opt);
        }
        ruleSel.value = rVal;
      }

      document.getElementById('calModalHeading').textContent = ev ? '编辑日程' : '新建日程';
      document.getElementById('calInputTitle').value = ev ? (ev.title || '') : '';
      const baseDay = presetYmd || state.calendar.selectedDate || fmtDateYmd(new Date());
      const startH = Number.isInteger(presetHour) ? presetHour : 9;
      const endH = Math.min(23, startH + 1);
      const pad2 = (n) => String(n).padStart(2, '0');
      document.getElementById('calInputStart').value = ev ? toDatetimeLocal(ev.dtStart) : `${baseDay}T${pad2(startH)}:00`;
      document.getElementById('calInputEnd').value = ev
        ? toDatetimeLocal(ev.dtEnd || (Number(ev.dtStart) + 3600000))
        : `${baseDay}T${pad2(endH)}:${endH === startH ? '59' : '00'}`;
      document.getElementById('calInputLoc').value = ev ? (ev.location || '') : '';
      document.getElementById('calInputDesc').value = ev ? (ev.description || '') : '';
      document.getElementById('calInputAllDay').checked = Boolean(ev && ev.allDay);
      openModalEl('calEventModal');
    }

    function closeCalEventModal() { closeModalEl('calEventModal'); }

    async function submitCalEvent() {
      const title = document.getElementById('calInputTitle').value.trim();
      if (!title) { showToast('请输入日程主题'); return; }
      const calTz = getEffectiveCalTimeZone();
      const dtStart = parseDatetimeLocalInCalTz(document.getElementById('calInputStart').value, calTz);
      const dtEnd = parseDatetimeLocalInCalTz(document.getElementById('calInputEnd').value, calTz);
      const selectedCalId = document.getElementById('calInputCalendar')?.value || state.calendar.editingCalendarId || '';
      const selectedRule = document.getElementById('calInputRule')?.value || '';
      const payload = {
        guid: state.calendar.editingGuid || undefined,
        calendarId: selectedCalId || undefined,
        rule: selectedRule,
        timezone: calTz,
        title,
        dtStart: Number.isFinite(dtStart) ? dtStart : Date.now(),
        dtEnd: Number.isFinite(dtEnd) ? dtEnd : (Date.now() + 3600000),
        location: document.getElementById('calInputLoc').value.trim(),
        description: document.getElementById('calInputDesc').value.trim(),
        allDay: document.getElementById('calInputAllDay').checked,
      };
      if (isDemoMode()) {
        const calObj = (state.calendar.calendars || []).find((c) => String(c.guid || c.id) === String(selectedCalId)) || (state.calendar.calendars || [])[0];
        const nextGuid = payload.guid || `demo-ev-${Date.now()}`;
        const evObj = {
          guid: nextGuid,
          id: nextGuid,
          calendarId: calObj ? String(calObj.guid || calObj.id) : 'demo-cal-life',
          calendarGuid: calObj ? String(calObj.guid || calObj.id) : 'demo-cal-life',
          colorHex: calObj ? calObj.colorHex : '#3F92FF',
          friendlyName: calObj ? calObj.friendlyName : '个人',
          displayName: calObj ? calObj.displayName : '个人',
          title: payload.title,
          dtStart: payload.dtStart,
          dtEnd: payload.dtEnd,
          startTime: payload.dtStart,
          dtstart: payload.dtStart,
          allDay: payload.allDay,
          location: payload.location,
          description: payload.description,
          rule: payload.rule,
        };
        const list = state.calendar.events || [];
        const idx = list.findIndex((x) => String(x.guid || x.id) === String(nextGuid));
        if (idx >= 0) list[idx] = evObj;
        else list.push(evObj);
        state.calendar.events = list;
        closeCalEventModal();
        renderCalendar();
        showToast('演示模式：已保存至模拟日程', '', null, 'success');
        return;
      }
      try {
        await api('/api/calendar/event/save', 'POST', payload);
        closeCalEventModal();
        showToast('日程已保存并同步');
        await syncCalendar(true);
      } catch (err) {
        showToast(`保存日程失败: ${err.message}`);
      }
    }

    async function deleteCalEvent(guid) {
      if (!confirm('确认删除该日程并同步到云端？')) return;
      if (isDemoMode()) {
        state.calendar.events = (state.calendar.events || []).filter((x) => String(x.guid || x.id) !== String(guid));
        renderCalendar();
        showToast('演示模式：已删除模拟日程', '', null, 'success');
        return;
      }
      try {
        await api('/api/calendar/event/delete', 'POST', { guid });
        await syncCalendar(true);
      } catch (err) {
        showToast(`删除日程失败: ${err.message}`);
      }
    }

    function exportCalendarIcs() {
      if (isDemoMode()) {
        showToast('演示模式：模拟日程暂不支持导出 .ics', '', null, 'warn');
        return;
      }
      window.open('/api/calendar/export.ics', '_blank');
    }

    /* ===== 录音机同步 ===== */
    state.recorder = { category: 'all', items: [], filtered: [], loaded: false };

    async function syncRecorder(silent = false) {
      if (isDemoMode()) {
        if (!state.recorder.loaded || _demoRealAppBackup === null) {
          enterDemoAppMocks();
        } else {
          renderRecorderList();
        }
        if (!silent) showToast('演示模式：已加载模拟录音', '', null, 'success');
        return;
      }
      const btn = document.getElementById('btnSyncRecorder');
      if (btn) { btn.disabled = true; btn.textContent = '同步中...'; }
      try {
        const res = await api('/api/recorder/sync', 'POST', {});
        state.recorder.items = res.items || [];
        state.recorder.loaded = true;
        renderRecorderList();
      } catch (err) {
        if (!silent) showToast(`录音同步失败: ${err.message}`);
        const tbody = document.getElementById('recListBody');
        if (tbody && !state.recorder.loaded) {
          tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--md-error); padding:24px;">${escapeHtml(err.message)}</td></tr>`;
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '同步录音'; }
      }
    }

    function switchRecCat(btn) {
      document.querySelectorAll('#page-recorder .fm-tab').forEach((el) => el.classList.remove('active'));
      btn.classList.add('active');
      state.recorder.category = btn.getAttribute('data-rec-cat') || 'all';
      renderRecorderList();
    }

    function getCloudTranscriptInfo(item) {
      if (!item || item.source !== 'cloud') {
        return { summaryText: '', transcriptText: '', segments: [], hasSummary: false, hasTranscript: false };
      }
      const normalize = (v) => {
        if (!v) return '';
        if (typeof v === 'string') return v.trim();
        if (Array.isArray(v)) {
          return v.map((x) => (typeof x === 'string' ? x.trim() : (x && (x.content || x.text || x.summary || '')) || '')).filter(Boolean).join('\n').trim();
        }
        return typeof v === 'object' ? String(v.content || v.text || v.summary || '').trim() : String(v).trim();
      };
      const summaryText = String(item.summaryText || normalize(item.organizes) || '').trim();
      const transcriptText = String(item.transcriptText || normalize(item.recognizes) || normalize(item.transcript) || '').trim();
      const segments = Array.isArray(item.segments) ? item.segments : [];
      return {
        summaryText,
        transcriptText,
        segments,
        hasSummary: Boolean(item.hasSummary || summaryText),
        hasTranscript: Boolean(item.hasTranscript || transcriptText),
      };
    }

    var _activeCloudTranscriptItem = null;

    function renderRecorderList() {
      const tbody = document.getElementById('recListBody');
      if (!tbody) return;
      const src = document.getElementById('recSourceFilter')?.value || 'all';
      const cat = state.recorder.category || 'all';
      const filtered = (state.recorder.items || []).filter((item) => {
        if (src !== 'all' && item.source !== src) return false;
        if (cat !== 'all' && item.category !== cat) return false;
        return true;
      });
      state.recorder.filtered = filtered;
      if (!filtered.length) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:var(--muted); padding:24px;">暂无匹配的录音记录</td></tr>';
        return;
      }
      tbody.innerHTML = filtered.map((item, idx) => {
        const fullName = slotName(item.slot || 'phone');
        const shortSrc = item.source === 'cloud'
          ? '云端'
          : `${isPadSlot(item.slot || 'phone') ? '平板' : '手机'} · ${fullName.replace(/^.+?的\s*/, '')}`;
        const srcBadge = item.source === 'cloud'
          ? '<span class="tag ok rec-src-tag">云端</span>'
          : `<span class="tag rec-src-tag" title="${escapeHtml(fullName)}">${escapeHtml(shortSrc)}</span>`;
        const cloudMeta = getCloudTranscriptInfo(item);
        const cloudTags = item.source === 'cloud'
          ? `${cloudMeta.hasSummary ? '<span class="tag ok" style="margin-left:6px;">含纪要</span>' : ''}${cloudMeta.hasTranscript ? '<span class="tag" style="margin-left:4px;">含转写</span>' : ''}`
          : '';
        const ts = item.modifiedAt || item.createTime || 0;
        const t = ts ? new Date(Number(ts) || ts).toLocaleString() : '-';
        const sz = item.size !== undefined ? item.size : (item.fileSize || 0);
        const dlUrl = item.downloadUrl || item.streamUrl || (item.slot && item.filePath ? `/api/fm/download?slot=${encodeURIComponent(item.slot)}&path=${encodeURIComponent(item.filePath)}` : '');
        const canPlay = Boolean(item.streamUrl || (item.slot && item.filePath));
        const hasCloudText = item.source === 'cloud' && (cloudMeta.hasSummary || cloudMeta.hasTranscript);
        return `
          <tr>
            <td>🎙 ${escapeHtml(item.title || item.fileName || '未命名录音')}${cloudTags}</td>
            <td>${srcBadge}</td>
            <td>${escapeHtml(formatBytes(sz))}</td>
            <td>${escapeHtml(t)}</td>
            <td class="fm-actions-col"><div class="row fm-actions-row">
              <button class="sm primary" onclick="playRecording(${idx})" ${!canPlay ? 'disabled' : ''}>播放</button>
              ${hasCloudText ? `<button class="sm" onclick="openCloudRecorderTranscript(${idx})">查看纪要</button>` : ''}
              ${dlUrl ? `<button class="sm" onclick="downloadRecording(${idx})">下载</button>` : ''}
              <button class="sm danger" onclick="deleteRecording(${idx})">删除</button>
            </div></td>
          </tr>
        `;
      }).join('');
    }

    function closeCloudRecorderTranscript() {
      _activeCloudTranscriptItem = null;
      const transBox = document.getElementById('recTranscriptBox');
      if (transBox) {
        transBox.style.display = 'none';
        transBox.innerHTML = '';
      }
    }

    function renderCloudRecorderTranscriptPanel(item) {
      const transBox = document.getElementById('recTranscriptBox');
      if (!transBox) return;
      if (!item || item.source !== 'cloud') {
        closeCloudRecorderTranscript();
        return;
      }
      const info = getCloudTranscriptInfo(item);
      if (!info.hasSummary && !info.hasTranscript) {
        closeCloudRecorderTranscript();
        return;
      }
      _activeCloudTranscriptItem = item;
      const title = item.title || item.fileName || '云端录音';
      const ts = item.modifiedAt || item.createTime || 0;
      const metaParts = ['vivo 云端录音'];
      if (ts) metaParts.push(new Date(Number(ts) || ts).toLocaleString());
      const sz = item.size !== undefined ? item.size : (item.fileSize || 0);
      if (sz > 0) metaParts.push(formatBytes(sz));

      const segHtml = info.segments.length
        ? `<div class="rec-seg-list">${info.segments.map((s) => {
            const label = [s.time, s.speaker].filter(Boolean).join(' ');
            return `<div class="rec-seg-item">${label ? `<span class="rec-seg-meta">${escapeHtml(label)}</span>` : ''}${escapeHtml(s.text || '')}</div>`;
          }).join('')}</div>`
        : `<div class="rec-summary-text">${escapeHtml(info.transcriptText)}</div>`;

      transBox.innerHTML = `
        <div class="rec-summary-head">
          <div>
            <div class="rec-summary-title">${escapeHtml(title)}</div>
            <div class="rec-summary-meta">${escapeHtml(metaParts.join(' · '))}</div>
          </div>
          <div class="row" style="gap:6px; flex-wrap:wrap;">
            <button class="sm" onclick="copyCurrentRecorderTranscript()">复制全文</button>
            <button class="sm primary" onclick="exportCurrentRecorderTranscriptToNote()">转为原子笔记</button>
            <button class="sm" onclick="closeCloudRecorderTranscript()">关闭</button>
          </div>
        </div>
        ${info.hasSummary ? `
          <div class="rec-summary-block">
            <div class="rec-summary-label">AI 纪要</div>
            <div class="rec-summary-text">${escapeHtml(info.summaryText)}</div>
          </div>
        ` : ''}
        ${info.hasTranscript ? `
          <div class="rec-summary-block">
            <div class="rec-summary-label">全文转写</div>
            ${segHtml}
          </div>
        ` : ''}
      `;
      transBox.style.display = 'flex';
    }

    function openCloudRecorderTranscript(idx) {
      const item = (state.recorder.filtered || [])[idx];
      if (!item || item.source !== 'cloud') return;
      renderCloudRecorderTranscriptPanel(item);
      const transBox = document.getElementById('recTranscriptBox');
      if (transBox && typeof transBox.scrollIntoView === 'function') {
        transBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }

    function buildRecorderTranscriptMarkdown(item) {
      const info = getCloudTranscriptInfo(item);
      const parts = [];
      if (info.hasSummary) parts.push(`## AI 纪要\n\n${info.summaryText}`);
      if (info.hasTranscript) parts.push(`## 全文转写\n\n${info.transcriptText}`);
      return parts.join('\n\n').trim();
    }

    async function copyCurrentRecorderTranscript() {
      const item = _activeCloudTranscriptItem;
      if (!item) return;
      const md = buildRecorderTranscriptMarkdown(item);
      if (!md) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(md);
        } else {
          await api('/api/relay/copy-text', 'POST', { text: md });
        }
        showToast('已复制录音纪要与转写全文', '', null, 'success');
      } catch (err) {
        showToast(`复制失败：${err.message}`, '', null, 'error');
      }
    }

    async function exportCurrentRecorderTranscriptToNote() {
      const item = _activeCloudTranscriptItem;
      if (!item) return;
      const title = `${item.title || item.fileName || '录音'} - 纪要`;
      const md = buildRecorderTranscriptMarkdown(item);
      if (!md) {
        showToast('当前云端录音没有可导出的纪要或转写内容', '', null, 'warn');
        return;
      }
      if (isDemoMode()) {
        const fakeGuid = `demo-note-rec-${Date.now()}`;
        const fakeHtml = md.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
        state.notes.notes.unshift({
          guid: fakeGuid,
          title,
          content: fakeHtml,
          plainText: md,
          bookGuid: state.notes.books[0] ? state.notes.books[0].guid : 'demo-book-1',
          updatedAt: Date.now(),
          createdAt: Date.now(),
        });
        if (typeof renderNotesList === 'function') renderNotesList();
        showToast('演示模式：已模拟转为原子笔记', '查看笔记', () => {
          if (typeof navTo === 'function') navTo('notes');
          if (typeof openNoteDetail === 'function') openNoteDetail(fakeGuid, { force: true }).catch(() => {});
        }, 'success');
        return;
      }
      try {
        const conv = await api('/api/notes/markdown/convert', 'POST', {
          direction: 'md2html',
          content: md,
        });
        const saved = await api('/api/notes/save', 'POST', {
          title,
          content: conv.html || '',
        });
        if (Array.isArray(saved.notes) && state.notes) {
          state.notes.notes = saved.notes;
          if (typeof renderNotesList === 'function') renderNotesList();
        }
        const savedGuid = saved.guid || '';
        showToast('已转为原子笔记', '查看笔记', () => {
          if (typeof navTo === 'function') navTo('notes');
          if (savedGuid && typeof openNoteDetail === 'function') openNoteDetail(savedGuid, { force: true }).catch(() => {});
        }, 'success');
      } catch (err) {
        showToast(`转为原子笔记失败：${err.message}`, '', null, 'error');
      }
    }

    function downloadRecording(idx) {
      if (isDemoMode()) {
        showToast('演示模式：模拟录音不支持真实下载', '', null, 'warn');
        return;
      }
      const item = (state.recorder.filtered || [])[idx];
      if (!item) return;
      if (item.slot && item.filePath) {
        const name = item.fileName || item.title || 'recording.m4a';
        const prevActive = state.connections && state.connections.activeSlot;
        if (state.connections && item.slot) state.connections.activeSlot = item.slot;
        fmDownload(item.filePath, name, item.size || item.fileSize || 0).finally(() => {
          if (state.connections && prevActive) state.connections.activeSlot = prevActive;
        });
        return;
      }
      const dlUrl = item.downloadUrl || item.streamUrl || '';
      if (dlUrl) {
        const rawName = String(item.fileName || item.title || 'recording.m4a').trim();
        const safeName = /\.(m4a|mp4|mp3|wav|flac|amr|aac|ogg)$/i.test(rawName) ? rawName : `${rawName}.m4a`;
        const a = document.createElement('a');
        a.href = dlUrl;
        a.download = safeName;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast(`正在下载云端录音：${safeName}`, '', null, 'success');
      }
    }

    function playRecording(idx) {
      const item = (state.recorder.filtered || [])[idx];
      if (!item) return;
      const audio = document.getElementById('recAudioPlayer');
      const titleEl = document.getElementById('recPlayerTitle');
      const metaEl = document.getElementById('recPlayerMeta');
      const url = item.streamUrl || (item.slot && item.filePath ? `/api/fm/download?slot=${encodeURIComponent(item.slot)}&path=${encodeURIComponent(item.filePath)}&inline=1` : '');
      const sz = item.size !== undefined ? item.size : (item.fileSize || 0);
      if (titleEl) titleEl.textContent = item.title || item.fileName || '录音回放';
      if (metaEl) metaEl.textContent = `${item.source === 'cloud' ? 'vivo 云端' : slotName(item.slot || 'phone')} · ${formatBytes(sz)}`;
      if (item.source === 'cloud') {
        renderCloudRecorderTranscriptPanel(item);
      } else {
        closeCloudRecorderTranscript();
      }
      if (!url) { showToast('此条云端录音仅提供元数据/转写纪要，请在设备端查看音频'); return; }
      if (audio) {
        audio.onerror = () => {
          showToast('录音音频加载失败，请确认账号登录态或设备连接状态后重试', '', null, 'error');
        };
        audio.src = url;
        audio.play().catch(() => {});
      }
    }

    async function deleteRecording(idx) {
      const item = (state.recorder.filtered || [])[idx];
      if (!item) return;
      if (!confirm(`确认删除录音？\n${item.title || item.fileName}`)) return;
      if (isDemoMode()) {
        const delKey = item.guid || item.id;
        state.recorder.items = (state.recorder.items || []).filter((x) => (x.guid || x.id) !== delKey);
        renderRecorderList();
        showToast('演示模式：已删除模拟录音', '', null, 'success');
        return;
      }
      try {
        await api('/api/recorder/delete', 'POST', {
          source: item.source,
          slot: item.slot,
          filePath: item.filePath,
          localId: item.localId,
          guid: item.guid,
        });
        await syncRecorder(true);
      } catch (err) {
        showToast(`删除录音失败: ${err.message}`);
      }
    }

