    /* ===== Extras Hub (其他功能), Reverse Audio Streaming & Cache Management ===== */
    const EXTRAS_CATEGORIES = Object.freeze({
      'reverse-audio': {
        title: '反向音频流',
        sub: '将电脑系统声音通过局域网或 ADB 实时发送到手机/平板浏览器播放',
      },
    });
    let activeExtrasCategory = '';
    const _revAudio = {
      status: { running: false, clientCount: 0, bufferMs: 80, clientVolume: 100, clientMuted: false, stats: {} },
      ws: null,
      audioCtx: null,
      stream: null,
      workletNode: null,
      workletUrl: '',
      processor: null,
      sourceNode: null,
      oscillator: null,
      gainNode: null,
      silentGain: null,
      busy: false,
      lastVuAt: 0,
      volDragging: false,
      lastVolSendAt: 0,
      volSendTimer: null,
      localVolume: 100,
      localMuted: false,
      localBufferMs: 80,
    };

    const _REV_AUDIO_CAPTURE_WORKLET = `
      class ReverseAudioCaptureProcessor extends AudioWorkletProcessor {
        constructor(options) {
          super();
          const opts = (options && options.processorOptions) || {};
          this.channels = opts.channels === 1 ? 1 : 2;
          this.chunkFrames = Math.max(256, Math.round(sampleRate * 0.02));
          this.pcm = new Int16Array(this.chunkFrames * this.channels);
          this.writeFrame = 0;
          this.peak = 0;
        }
        process(inputs) {
          const input = inputs[0];
          if (!input || !input.length) return true;
          const ch0 = input[0];
          if (!ch0 || !ch0.length) return true;
          const ch1 = input.length > 1 ? input[1] : ch0;
          const len = ch0.length;
          const chs = this.channels;
          for (let i = 0; i < len; i += 1) {
            const s0 = ch0[i] || 0;
            const c0 = s0 < -1 ? -1 : (s0 > 1 ? 1 : s0);
            const a0 = c0 < 0 ? -c0 : c0;
            if (a0 > this.peak) this.peak = a0;
            if (chs === 1) {
              const s1 = ch1[i] || 0;
              const m = Math.max(-1, Math.min(1, 0.5 * (s0 + s1)));
              this.pcm[this.writeFrame] = m < 0 ? Math.round(m * 32768) : Math.round(m * 32767);
            } else {
              const s1 = ch1[i] || 0;
              const c1 = s1 < -1 ? -1 : (s1 > 1 ? 1 : s1);
              const a1 = c1 < 0 ? -c1 : c1;
              if (a1 > this.peak) this.peak = a1;
              const off = this.writeFrame * 2;
              this.pcm[off] = c0 < 0 ? Math.round(c0 * 32768) : Math.round(c0 * 32767);
              this.pcm[off + 1] = c1 < 0 ? Math.round(c1 * 32768) : Math.round(c1 * 32767);
            }
            this.writeFrame += 1;
            if (this.writeFrame >= this.chunkFrames) {
              const out = this.pcm;
              this.port.postMessage({ buffer: out.buffer, peak: this.peak }, [out.buffer]);
              this.pcm = new Int16Array(this.chunkFrames * chs);
              this.writeFrame = 0;
              this.peak = 0;
            }
          }
          return true;
        }
      }
      registerProcessor('reverse-audio-capture-processor', ReverseAudioCaptureProcessor);
    `;

    function _playExtrasViewAnim(el, cls) {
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

    function openExtrasCategory(catId, { animate = true } = {}) {
      const meta = EXTRAS_CATEGORIES[catId];
      if (!meta) return;
      const homeView = document.getElementById('extrasHomeView');
      const detailView = document.getElementById('extrasDetailView');
      const titleEl = document.getElementById('extrasDetailTitle');
      const subEl = document.getElementById('extrasDetailSub');
      activeExtrasCategory = catId;
      if (homeView) {
        homeView.classList.remove('settings-anim-forward', 'settings-anim-back');
        homeView.classList.add('settings-view-hidden');
      }
      if (detailView) detailView.classList.remove('settings-view-hidden');
      document.querySelectorAll('#extrasDetailView .settings-stack > .card[data-extras-cat]').forEach((card) => {
        card.classList.toggle('cat-active', card.getAttribute('data-extras-cat') === catId);
      });
      if (titleEl) titleEl.textContent = meta.title;
      if (subEl) subEl.textContent = meta.sub;
      if (catId === 'reverse-audio') {
        loadReverseAudioStatus().catch(() => {});
        const srcEl = document.getElementById('reverseAudioSourceSelect');
        if (srcEl && srcEl.value === 'wasapi-process') {
          loadReverseAudioSessions().catch(() => {});
        }
      }
      if (animate) _playExtrasViewAnim(detailView, 'settings-anim-forward');
      else if (detailView) detailView.classList.remove('settings-anim-forward', 'settings-anim-back');
      const mainEl = document.querySelector('main.main');
      if (mainEl && typeof mainEl.scrollTop === 'number') mainEl.scrollTop = 0;
    }

    function closeExtrasCategory({ animate = true } = {}) {
      const homeView = document.getElementById('extrasHomeView');
      const detailView = document.getElementById('extrasDetailView');
      const wasInCat = Boolean(activeExtrasCategory);
      activeExtrasCategory = '';
      if (detailView) {
        detailView.classList.remove('settings-anim-forward', 'settings-anim-back');
        detailView.classList.add('settings-view-hidden');
      }
      if (homeView) homeView.classList.remove('settings-view-hidden');
      if (animate && wasInCat) _playExtrasViewAnim(homeView, 'settings-anim-back');
      else if (homeView) homeView.classList.remove('settings-anim-forward', 'settings-anim-back');
      renderReverseAudioStatus(_revAudio.status);
    }

    function openExtras(catId = '') {
      loadReverseAudioStatus().catch(() => {});
      if (catId && EXTRAS_CATEGORIES[catId]) {
        openExtrasCategory(catId, { animate: currentPage === 'extras' });
      } else {
        closeExtrasCategory({ animate: currentPage === 'extras' && Boolean(activeExtrasCategory) });
      }
      navTo('extras');
    }

    function _collectConnectedAdbDeviceEntries() {
      const byKey = new Map();
      const seenSerials = new Set();
      const classifyTransport = (serial, hint) => {
        if (hint === 'wireless' || hint === 'usb') return hint;
        const s = String(serial || '');
        return s.includes(':') ? 'wireless' : 'usb';
      };
      const addEntry = ({ serial, label, hardwareId = '', transport = '' }) => {
        const ser = String(serial || '').trim();
        if (!ser || seenSerials.has(ser)) return;
        const tr = classifyTransport(ser, transport);
        const key = hardwareId ? `hw:${hardwareId}` : `ser:${ser}`;
        const existing = byKey.get(key);
        if (existing) {
          // Prefer wired USB when the same physical device has both wired and wireless ADB
          if (existing.transport === 'wireless' && tr === 'usb') {
            seenSerials.add(ser);
            byKey.set(key, { serial: ser, label: label || existing.label || ser, transport: tr });
          } else if (!existing.label || existing.label === existing.serial) {
            if (label) existing.label = label;
          }
          return;
        }
        seenSerials.add(ser);
        byKey.set(key, { serial: ser, label: label || ser, transport: tr });
      };

      const conns = state.connections || {};
      const slotDevices = Array.isArray(conns.devices) ? conns.devices : [];
      slotDevices.forEach((d) => {
        if (!d || typeof d !== 'object') return;
        const name = (typeof displayDeviceName === 'function')
          ? displayDeviceName(d.deviceInfo || d, slotName(d.slot || 'phone'))
          : (d.deviceName || d.slot || '');
        const hw = d.hardwareId || (d.deviceInfo && d.deviceInfo.hardwareId) || (d.adb && d.adb.hardwareId) || '';
        const adbInfo = d.adb || {};
        if (adbInfo.usbSerial) addEntry({ serial: adbInfo.usbSerial, label: name, hardwareId: hw, transport: 'usb' });
        if (adbInfo.serial) addEntry({ serial: adbInfo.serial, label: name, hardwareId: hw, transport: adbInfo.transport || '' });
        if (adbInfo.wirelessSerial) addEntry({ serial: adbInfo.wirelessSerial, label: name, hardwareId: hw, transport: 'wireless' });
        const connSer = d.serial || d.adbSerial || (d.deviceInfo && d.deviceInfo.adbSerial) || '';
        if (connSer) addEntry({ serial: connSer, label: name, hardwareId: hw });
      });

      Object.entries(conns).forEach(([slot, c]) => {
        if (!c || typeof c !== 'object' || slot === 'activeSlot' || slot === 'devices' || slot === 'autoConnectSuspended') return;
        const ser = c.serial || c.adbSerial || (c.deviceInfo && c.deviceInfo.adbSerial) || '';
        if (!ser) return;
        const name = (typeof displayDeviceName === 'function')
          ? displayDeviceName(c.deviceInfo || c, slotName(slot))
          : (c.deviceName || slot);
        const hw = c.hardwareId || (c.deviceInfo && c.deviceInfo.hardwareId) || '';
        addEntry({ serial: ser, label: name, hardwareId: hw });
      });

      const usbList = Array.isArray(state.usbDevices) ? state.usbDevices : [];
      usbList.forEach((d) => {
        if (!d || d.state !== 'device' || !d.serial) return;
        const name = d.marketName || d.model || d.product || d.serial;
        addEntry({
          serial: d.serial,
          label: name,
          hardwareId: d.hardwareId || '',
          transport: d.transport || '',
        });
      });

      return Array.from(byKey.values());
    }

    function renderReverseAudioStatus(status) {
      if (status && typeof status === 'object') {
        _revAudio.status = status;
      }
      const st = _revAudio.status || { running: false };
      const running = Boolean(st.running);
      const clientCount = Number(st.clientCount) || 0;
      const bps = Number(st.stats && st.stats.bps) || 0;
      const kbps = Math.round(bps / 1000);
      const bytesSent = Number(st.stats && st.stats.bytesSent) || 0;

      if (st.bufferMs !== undefined && Number.isFinite(Number(st.bufferMs))) {
        _revAudio.localBufferMs = Math.round(Number(st.bufferMs));
      }
      if (st.clientVolume !== undefined && Number.isFinite(Number(st.clientVolume))) {
        _revAudio.localVolume = Math.max(0, Math.min(150, Math.round(Number(st.clientVolume))));
      }
      if (st.clientMuted !== undefined) {
        _revAudio.localMuted = Boolean(st.clientMuted);
      }

      const bufSel = document.getElementById('reverseAudioBufferSelect');
      if (bufSel && ['40', '80', '160'].includes(String(_revAudio.localBufferMs))) {
        bufSel.value = String(_revAudio.localBufferMs);
      }
      const volSlider = document.getElementById('reverseAudioVolumeSlider');
      if (volSlider && !_revAudio.volDragging) {
        volSlider.value = String(_revAudio.localVolume);
      }
      const volVal = document.getElementById('reverseAudioVolumeVal');
      if (volVal) {
        volVal.textContent = `${_revAudio.localVolume}%`;
      }
      const muteBtn = document.getElementById('btnReverseAudioMute');
      if (muteBtn) {
        muteBtn.textContent = _revAudio.localMuted ? '取消静音' : '静音';
        muteBtn.classList.toggle('danger', _revAudio.localMuted);
      }

      const summaryEl = document.getElementById('extrasSummaryReverseAudio');
      if (summaryEl) {
        summaryEl.textContent = running
          ? `运行中 · ${clientCount} 台播放端${kbps > 0 ? ` · ${kbps} kbps` : ''}`
          : '未开启 · 将电脑声音实时发送到手机/平板播放';
      }

      const streaming = running && Boolean(st.ingestConnected || st.nativeCapture);
      const hasCapErr = !running && Boolean(st.captureError);
      const tagEl = document.getElementById('reverseAudioStatusTag');
      if (tagEl) {
        tagEl.textContent = running ? (streaming ? '串流中' : '等待采集') : (hasCapErr ? '采集异常' : '未开启');
        tagEl.className = `tag ${running ? (streaming ? 'ok' : 'warn') : (hasCapErr ? 'warn' : '')}`.trim();
      }

      const toggleBtn = document.getElementById('btnToggleReverseAudio');
      if (toggleBtn) {
        toggleBtn.disabled = _revAudio.busy;
        toggleBtn.textContent = _revAudio.busy
          ? (running ? '正在停止...' : '正在开启...')
          : (running ? '停止反向音频流' : '开启反向音频流');
        toggleBtn.classList.toggle('danger', running);
        toggleBtn.classList.toggle('primary', !running);
      }

      const statsEl = document.getElementById('reverseAudioStatsText');
      if (statsEl) {
        if (running) {
          const fmtBytes = formatBytes(bytesSent);
          const modeLabel = st.nativeCapture
            ? (st.source === 'wasapi-process'
              ? `进程独立捕获${st.targetProcessName ? `（${st.targetProcessName}）` : ''}`
              : '原生 WASAPI 系统声音')
            : '浏览器采集';
          statsEl.textContent = `${modeLabel} · 播放端 ${clientCount} 台 · 规格 ${Math.round((Number(st.sampleRate) || 48000) / 1000)}kHz/${Number(st.channels) === 1 ? '单声道' : '立体声'} · 码率 ${kbps} kbps · 已发送 ${fmtBytes === '-' ? '0 B' : fmtBytes}`;
        } else if (hasCapErr) {
          statsEl.textContent = `上次采集已中断：${st.captureError}`;
        } else {
          statsEl.textContent = '开启后可将电脑音频通过原生 WASAPI / 进程独立捕获发送到手机或平板浏览器播放（零驱动、零浏览器压缩）';
        }
      }

      const idleHint = document.getElementById('reverseAudioConnectIdleHint');
      const panel = document.getElementById('reverseAudioConnectPanel');
      if (idleHint) idleHint.style.display = running ? 'none' : '';
      if (panel) panel.style.display = running ? 'flex' : 'none';

      const lanInput = document.getElementById('reverseAudioLanUrl');
      if (lanInput) lanInput.value = st.lanUrl || '';
      const adbInput = document.getElementById('reverseAudioAdbUrl');
      if (adbInput) adbInput.value = st.adbUrl || '';

      const qrWrap = document.getElementById('reverseAudioQrWrap');
      const qrImg = document.getElementById('reverseAudioQrImg');
      if (qrWrap && qrImg) {
        if (running && st.qrDataUrl) {
          qrImg.src = st.qrDataUrl;
          qrWrap.style.display = '';
        } else {
          qrWrap.style.display = 'none';
          qrImg.removeAttribute('src');
        }
      }

      const devRow = document.getElementById('reverseAudioDevicesRow');
      if (devRow) {
        devRow.innerHTML = '';
        const devs = _collectConnectedAdbDeviceEntries();
        if (!devs.length) {
          const span = document.createElement('span');
          span.className = 'hint';
          span.style.margin = '0';
          span.textContent = '未检测到已连接的 ADB 设备，可使用下方局域网二维码扫码打开播放。';
          devRow.appendChild(span);
        } else {
          devs.forEach((d) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sm primary';
            const trLabel = d.transport === 'wireless' ? '无线 ADB' : '有线 ADB';
            btn.textContent = `在 ${d.label}（${trLabel}）打开播放器`;
            btn.disabled = _revAudio.busy;
            btn.onclick = () => openReverseAudioOnDevice(d.serial);
            devRow.appendChild(btn);
          });
        }
      }

      if (!running) {
        if (!_revAudio.busy && (_revAudio.ws || _revAudio.stream || _revAudio.audioCtx || _revAudio.processor || _revAudio.workletNode)) {
          _teardownLocalAudioCapture();
        } else {
          const vu = document.getElementById('reverseAudioVuFill');
          if (vu) vu.style.width = '0%';
        }
      }
    }

    async function loadReverseAudioStatus() {
      const res = await api('/api/reverse-audio/status');
      if (res && res.status) renderReverseAudioStatus(res.status);
      return res;
    }

    function _teardownLocalAudioCapture() {
      if (_revAudio.ws) {
        try { _revAudio.ws.close(); } catch (_) {}
        _revAudio.ws = null;
      }
      if (_revAudio.workletNode) {
        try { _revAudio.workletNode.disconnect(); } catch (_) {}
        try { _revAudio.workletNode.port.onmessage = null; } catch (_) {}
        _revAudio.workletNode = null;
      }
      if (_revAudio.workletUrl) {
        try { URL.revokeObjectURL(_revAudio.workletUrl); } catch (_) {}
        _revAudio.workletUrl = '';
      }
      if (_revAudio.processor) {
        try { _revAudio.processor.disconnect(); } catch (_) {}
        _revAudio.processor.onaudioprocess = null;
        _revAudio.processor = null;
      }
      if (_revAudio.silentGain) {
        try { _revAudio.silentGain.disconnect(); } catch (_) {}
        _revAudio.silentGain = null;
      }
      if (_revAudio.oscillator) {
        try { _revAudio.oscillator.stop(); } catch (_) {}
        try { _revAudio.oscillator.disconnect(); } catch (_) {}
        _revAudio.oscillator = null;
      }
      if (_revAudio.sourceNode) {
        try { _revAudio.sourceNode.disconnect(); } catch (_) {}
        _revAudio.sourceNode = null;
      }
      if (_revAudio.gainNode) {
        try { _revAudio.gainNode.disconnect(); } catch (_) {}
        _revAudio.gainNode = null;
      }
      if (_revAudio.stream) {
        try { _revAudio.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
        _revAudio.stream = null;
      }
      if (_revAudio.audioCtx) {
        try { _revAudio.audioCtx.close().catch(() => {}); } catch (_) {}
        _revAudio.audioCtx = null;
      }
      const vu = document.getElementById('reverseAudioVuFill');
      if (vu) vu.style.width = '0%';
    }

    async function _startLocalAudioCapture({ token, sampleRate, channels, source }) {
      _teardownLocalAudioCapture();

      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error('当前环境不支持 Web Audio API');
      const audioCtx = new Ctx({ sampleRate });
      _revAudio.audioCtx = audioCtx;
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume().catch(() => {});
      }

      let sourceNode;
      if (source === 'tone') {
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 440;
        g.gain.value = 0.16;
        osc.connect(g);
        osc.start();
        _revAudio.oscillator = osc;
        _revAudio.gainNode = g;
        sourceNode = g;
      } else if (source === 'mic') {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            channelCount: { ideal: channels },
            sampleRate: { ideal: sampleRate },
            sampleSize: { ideal: 16 },
          },
          video: false,
        });
        const micTrack = stream.getAudioTracks()[0];
        if (micTrack) {
          try { if ('contentHint' in micTrack) micTrack.contentHint = 'music'; } catch (_) {}
          await micTrack.applyConstraints({ echoCancellation: false, noiseSuppression: false, autoGainControl: false }).catch(() => {});
          micTrack.addEventListener('ended', () => {
            if (_revAudio.stream === stream) _teardownLocalAudioCapture();
          }, { once: true });
        }
        _revAudio.stream = stream;
        sourceNode = audioCtx.createMediaStreamSource(stream);
      } else {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
          throw new Error('当前环境不支持系统声音捕获（请使用桌面客户端或切换为麦克风/测试音）');
        }
        const stream = await navigator.mediaDevices.getDisplayMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            channelCount: { ideal: channels },
            sampleRate: { ideal: sampleRate },
            sampleSize: { ideal: 16 },
            googEchoCancellation: false,
            googAutoGainControl: false,
            googAutoGainControl2: false,
            googNoiseSuppression: false,
            googNoiseSuppression2: false,
            googHighpassFilter: false,
            googTypingNoiseDetection: false,
          },
          video: true,
        });
        stream.getVideoTracks().forEach((t) => {
          try { t.stop(); } catch (_) {}
          try { stream.removeTrack(t); } catch (_) {}
        });
        const audioTracks = stream.getAudioTracks();
        if (!audioTracks.length) {
          stream.getTracks().forEach((t) => t.stop());
          throw new Error('未获取到系统音频轨道，请确认运行在 Electron 桌面端或改用 440Hz 测试音');
        }
        const sysTrack = audioTracks[0];
        try { if ('contentHint' in sysTrack) sysTrack.contentHint = 'music'; } catch (_) {}
        await sysTrack.applyConstraints({
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        }).catch(() => {});
        sysTrack.addEventListener('ended', () => {
          if (_revAudio.stream === stream) _teardownLocalAudioCapture();
        }, { once: true });
        _revAudio.stream = stream;
        sourceNode = audioCtx.createMediaStreamSource(stream);
      }
      _revAudio.sourceNode = sourceNode;

      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${location.host}/api/reverse-audio/ingest?token=${encodeURIComponent(token)}`);
      ws.binaryType = 'arraybuffer';
      _revAudio.ws = ws;
      ws.onclose = () => {
        if (_revAudio.ws === ws) _teardownLocalAudioCapture();
      };

      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('反向音频采集通道连接超时')), 5000);
        ws.onopen = () => {
          clearTimeout(t);
          resolve();
        };
        ws.onerror = () => {
          clearTimeout(t);
          reject(new Error('反向音频采集通道连接失败'));
        };
      });

      const actualSampleRate = Math.round(audioCtx.sampleRate || sampleRate);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'config', sampleRate: actualSampleRate, channels }));
      }

      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      _revAudio.silentGain = silentGain;

      const updateVu = (peak) => {
        const now = Date.now();
        if (now - _revAudio.lastVuAt > 65) {
          _revAudio.lastVuAt = now;
          const vu = document.getElementById('reverseAudioVuFill');
          if (vu) vu.style.width = `${Math.min(100, Math.round(peak * 140))}%`;
        }
      };

      if (audioCtx.audioWorklet && typeof AudioWorkletNode === 'function') {
        try {
          const blob = new Blob([_REV_AUDIO_CAPTURE_WORKLET], { type: 'application/javascript' });
          _revAudio.workletUrl = URL.createObjectURL(blob);
          await audioCtx.audioWorklet.addModule(_revAudio.workletUrl);
          const node = new AudioWorkletNode(audioCtx, 'reverse-audio-capture-processor', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [channels],
            processorOptions: { channels },
          });
          node.port.onmessage = (ev) => {
            if (!_revAudio.ws || _revAudio.ws.readyState !== WebSocket.OPEN) return;
            const d = ev.data;
            if (!d || !d.buffer) return;
            try {
              _revAudio.ws.send(d.buffer);
            } catch (_) {}
            updateVu(Number(d.peak) || 0);
          };
          sourceNode.connect(node);
          node.connect(silentGain);
          silentGain.connect(audioCtx.destination);
          _revAudio.workletNode = node;
          return;
        } catch (_) {
          if (_revAudio.workletUrl) {
            try { URL.revokeObjectURL(_revAudio.workletUrl); } catch (_) {}
            _revAudio.workletUrl = '';
          }
        }
      }

      const processor = audioCtx.createScriptProcessor(2048, channels, channels);
      _revAudio.processor = processor;

      processor.onaudioprocess = (ev) => {
        if (!_revAudio.ws || _revAudio.ws.readyState !== WebSocket.OPEN) return;
        const input = ev.inputBuffer;
        const len = input.length;
        const chCount = Math.min(channels, input.numberOfChannels);
        const pcm = new Int16Array(len * channels);
        let peak = 0;
        const chData = [];
        for (let ch = 0; ch < chCount; ch += 1) chData.push(input.getChannelData(ch));
        for (let i = 0; i < len; i += 1) {
          for (let ch = 0; ch < channels; ch += 1) {
            const sample = chData[ch < chCount ? ch : 0][i] || 0;
            const clamped = Math.max(-1, Math.min(1, sample));
            const av = Math.abs(clamped);
            if (av > peak) peak = av;
            pcm[i * channels + ch] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
          }
        }
        try {
          _revAudio.ws.send(pcm.buffer);
        } catch (_) {}
        updateVu(peak);
      };

      sourceNode.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(audioCtx.destination);
    }

    function renderReverseAudioVu(peak) {
      const vu = document.getElementById('reverseAudioVuFill');
      if (!vu) return;
      const pct = Math.max(0, Math.min(100, Math.round((Number(peak) || 0) * 140)));
      vu.style.width = `${pct}%`;
    }

    async function loadReverseAudioSessions() {
      const sel = document.getElementById('reverseAudioProcessSelect');
      const hint = document.getElementById('reverseAudioProcessHint');
      if (!sel) return;
      const prevVal = sel.value;
      try {
        const res = await api('/api/reverse-audio/sessions');
        if (hint) {
          if (res && res.processLoopbackSupported) {
            hint.textContent = `仅捕获所选软件及其子进程音频（Win Build ${res.osBuild || ''} 原生支持，不混入系统提示音）`;
          } else {
            hint.textContent = (res && res.error) || '当前系统版本不支持 Process Loopback（需 Windows 10 Build 20348+ / Windows 11）';
          }
        }
        const list = Array.isArray(res && res.sessions) ? res.sessions : [];
        sel.innerHTML = '';
        if (!list.length) {
          const opt = document.createElement('option');
          opt.value = '';
          opt.textContent = '暂无检测到音频进程（请先打开播放器并点击刷新）';
          sel.appendChild(opt);
          return;
        }
        list.forEach((s) => {
          const opt = document.createElement('option');
          opt.value = String(s.pid);
          opt.dataset.name = s.displayName || s.processName || `PID ${s.pid}`;
          const dot = s.active ? '● ' : '○ ';
          const titlePart = s.windowTitle && s.windowTitle !== s.displayName ? ` · ${s.windowTitle.slice(0, 18)}` : '';
          opt.textContent = `${dot}${s.displayName || s.processName} (${s.processName} · ${s.pid})${titlePart}`;
          sel.appendChild(opt);
        });
        if (prevVal && list.some((s) => String(s.pid) === prevVal)) {
          sel.value = prevVal;
        } else {
          const firstActive = list.find((s) => s.active) || list[0];
          if (firstActive) sel.value = String(firstActive.pid);
        }
      } catch (err) {
        if (hint) hint.textContent = `读取音频进程列表失败: ${err.message}`;
      }
    }

    function onReverseAudioSourceChange(val) {
      const row = document.getElementById('reverseAudioProcessRow');
      const isProc = val === 'wasapi-process';
      if (row) row.style.display = isProc ? '' : 'none';
      if (isProc) loadReverseAudioSessions().catch(() => {});
    }

    async function startReverseAudio() {
      if (_revAudio.busy) return;
      _revAudio.busy = true;
      renderReverseAudioStatus(_revAudio.status);
      try {
        const source = document.getElementById('reverseAudioSourceSelect')?.value || 'wasapi-system';
        const qualRaw = document.getElementById('reverseAudioQualitySelect')?.value || '48000:2';
        const [srStr, chStr] = qualRaw.split(':');
        const sampleRate = Number(srStr) || 48000;
        const channels = Number(chStr) || 2;
        const bufferMs = Number(document.getElementById('reverseAudioBufferSelect')?.value) || 80;

        let targetPid = 0;
        let targetProcessName = '';
        if (source === 'wasapi-process') {
          const procSel = document.getElementById('reverseAudioProcessSelect');
          targetPid = Number(procSel && procSel.value) || 0;
          const opt = procSel && procSel.selectedOptions && procSel.selectedOptions[0];
          targetProcessName = (opt && opt.dataset && opt.dataset.name) || '';
          if (!targetPid) {
            throw new Error('请先在下方选择一个目标软件进程，或点击「刷新列表」');
          }
        }

        const res = await api('/api/reverse-audio/start', 'POST', {
          source,
          targetPid,
          targetProcessName,
          sampleRate,
          channels,
          bufferMs,
          volume: _revAudio.localVolume,
          muted: _revAudio.localMuted,
          enableLan: true,
        });
        const st = res && res.status ? res.status : {};
        renderReverseAudioStatus(st);
        if (st.nativeCapture) {
          _teardownLocalAudioCapture();
          showToast(
            source === 'wasapi-process'
              ? `已开启进程独立捕获${targetProcessName ? `（${targetProcessName}）` : ''}`
              : '已开启原生 WASAPI 系统声音串流'
          );
        } else {
          try {
            await _startLocalAudioCapture({
              token: st.token,
              sampleRate: st.sampleRate || sampleRate,
              channels: st.channels || channels,
              source,
            });
            showToast('反向音频流已开启');
          } catch (capErr) {
            _teardownLocalAudioCapture();
            await api('/api/reverse-audio/stop', 'POST', {}).catch(() => {});
            throw capErr;
          }
        }
      } catch (err) {
        showErrorToast('开启反向音频流失败', err);
      } finally {
        _revAudio.busy = false;
        loadReverseAudioStatus().catch(() => {});
      }
    }

    async function stopReverseAudio() {
      if (_revAudio.busy) return;
      _revAudio.busy = true;
      renderReverseAudioStatus(_revAudio.status);
      try {
        _teardownLocalAudioCapture();
        const res = await api('/api/reverse-audio/stop', 'POST', {});
        if (res && res.status) renderReverseAudioStatus(res.status);
        showToast('反向音频流已停止');
      } catch (err) {
        showErrorToast('停止反向音频流失败', err);
      } finally {
        _revAudio.busy = false;
        renderReverseAudioStatus(_revAudio.status);
      }
    }

    async function toggleReverseAudio() {
      if (_revAudio.status && _revAudio.status.running) {
        await stopReverseAudio();
      } else {
        await startReverseAudio();
      }
    }

    async function openReverseAudioOnDevice(serial) {
      try {
        if (!_revAudio.status || !_revAudio.status.running) {
          await startReverseAudio();
          if (!_revAudio.status || !_revAudio.status.running) return;
        }
        await api('/api/reverse-audio/open-device', 'POST', { serial });
        showToast('已在设备浏览器打开反向音频播放器');
      } catch (err) {
        showErrorToast('打开设备播放器失败', err);
      }
    }

    async function _pushReverseAudioConfig(patch) {
      try {
        const res = await api('/api/reverse-audio/config', 'POST', patch);
        if (res && res.status) renderReverseAudioStatus(res.status);
      } catch (err) {
        showErrorToast('同步反向音频设置失败', err);
      }
    }

    function onReverseAudioBufferChange(val) {
      const ms = Math.max(20, Math.min(500, Math.round(Number(val) || 80)));
      _revAudio.localBufferMs = ms;
      _pushReverseAudioConfig({ bufferMs: ms });
    }

    function onReverseAudioVolumeInput(val) {
      const vol = Math.max(0, Math.min(150, Math.round(Number(val) || 0)));
      _revAudio.volDragging = true;
      _revAudio.localVolume = vol;
      _revAudio.localMuted = false;
      const valEl = document.getElementById('reverseAudioVolumeVal');
      if (valEl) valEl.textContent = `${vol}%`;
      const muteBtn = document.getElementById('btnReverseAudioMute');
      if (muteBtn) {
        muteBtn.textContent = '静音';
        muteBtn.classList.remove('danger');
      }
      const now = Date.now();
      if (now - _revAudio.lastVolSendAt >= 65) {
        _revAudio.lastVolSendAt = now;
        _pushReverseAudioConfig({ volume: vol, muted: false });
      } else {
        clearTimeout(_revAudio.volSendTimer);
        _revAudio.volSendTimer = setTimeout(() => {
          _revAudio.lastVolSendAt = Date.now();
          _pushReverseAudioConfig({ volume: vol, muted: false });
        }, 65);
      }
    }

    function onReverseAudioVolumeCommit(val) {
      _revAudio.volDragging = false;
      clearTimeout(_revAudio.volSendTimer);
      const vol = Math.max(0, Math.min(150, Math.round(Number(val) || 0)));
      _revAudio.localVolume = vol;
      _revAudio.localMuted = false;
      _pushReverseAudioConfig({ volume: vol, muted: false });
    }

    function toggleReverseAudioMute() {
      const nextMuted = !_revAudio.localMuted;
      _revAudio.localMuted = nextMuted;
      _pushReverseAudioConfig({ muted: nextMuted });
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pointerup', () => { _revAudio.volDragging = false; });
      window.addEventListener('pointercancel', () => { _revAudio.volDragging = false; });
      window.addEventListener('blur', () => { _revAudio.volDragging = false; });
    }

    async function copyReverseAudioUrl(kind) {
      const id = kind === 'adb' ? 'reverseAudioAdbUrl' : 'reverseAudioLanUrl';
      const val = document.getElementById(id)?.value || '';
      if (!val) {
        showToast('暂无可复制的地址');
        return;
      }
      try {
        await navigator.clipboard.writeText(val);
        showToast('已复制播放地址');
      } catch (_) {
        showToast('复制失败，请手动选中复制');
      }
    }

    /* ===== Settings: Cache Stats, Manual Clear & Auto-Clean ===== */
    function renderCacheStatus(data) {
      if (!data || typeof data !== 'object') return;
      state.cacheStatus = data;
      const sumEl = document.getElementById('cacheStatsSummary');
      const totalBytes = Number(data.totalBytes) || 0;
      const totalFiles = Number(data.totalFiles) || 0;
      const totalStr = totalBytes > 0 ? formatBytes(totalBytes) : '0 B';
      if (sumEl) {
        sumEl.textContent = `总计约 ${totalStr} · 共 ${totalFiles} 个缓存项`;
      }
      const brEl = document.getElementById('cacheStatsBreakdown');
      if (brEl && data.categories && typeof data.categories === 'object') {
        const parts = [];
        ['openCache', 'dragOut', 'tempArtifacts', 'memoryCache'].forEach((k) => {
          const cat = data.categories[k];
          if (!cat) return;
          const sz = Number(cat.bytes) > 0 ? formatBytes(cat.bytes) : '0 B';
          parts.push(`${cat.label}：${sz}（${Number(cat.files) || 0} 项）`);
        });
        if (data.categories.electronHttpCache && data.categories.electronHttpCache.supported) {
          parts.push('浏览器 HTTP 缓存：点击清理时一并清除（保留登录态）');
        }
        brEl.textContent = parts.join(' ｜ ') + '。不会删除登录态、偏好设置、壁纸、字体或已接收文件。';
      }
      if (typeof updateSettingsCategorySummaries === 'function') updateSettingsCategorySummaries();
    }

    async function loadCacheStatus() {
      try {
        const res = await api('/api/cache/status');
        renderCacheStatus(res);
        return res;
      } catch (err) {
        if (typeof showErrorToast === 'function') showErrorToast('刷新缓存统计失败', err);
        return null;
      }
    }

    async function clearAppCacheNow() {
      const btn = document.getElementById('btnClearCacheNow');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '清理中...';
      }
      try {
        const res = await api('/api/cache/clear', 'POST', { includeElectronCache: true });
        const freed = Number(res.freedBytes) > 0 ? formatBytes(res.freedBytes) : '0 B';
        const delCount = Number(res.deletedFiles) || 0;
        const skipCount = Number(res.skippedFiles) || 0;
        const extra = [
          res.electronCacheCleared ? '含 HTTP 缓存' : '',
          skipCount > 0 ? `跳过占用 ${skipCount} 项` : '',
        ].filter(Boolean).join('，');
        showToast(`已清理 ${freed} 缓存（${delCount} 项${extra ? `，${extra}` : ''}）`);
        if (res && res.stats) renderCacheStatus(res.stats);
        else await loadCacheStatus();
      } catch (err) {
        showErrorToast('清除缓存失败', err);
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = '立即清除缓存';
        }
      }
    }

    async function setAutoCleanCachePref(key, value) {
      try {
        const patch = {};
        patch[key] = value;
        const res = await api('/api/app/prefs', 'POST', patch);
        if (res && res.prefs) applyAppPrefs(res.prefs);
        showToast('自动清理设置已保存');
      } catch (err) {
        showErrorToast('保存自动清理设置失败', err);
      }
    }
