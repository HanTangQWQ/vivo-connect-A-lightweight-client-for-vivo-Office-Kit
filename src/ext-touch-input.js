'use strict';

const fs = require('fs');
const { spawn } = require('child_process');
const { resolveStylusHelperPath } = require('./vivo-stylus-manager');

function parseWindowHwndFromSourceId(sourceId) {
  const m = /^window:(\d+):/i.exec(String(sourceId || '').trim());
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function sanitizeBounds(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const width = Number(raw.width !== undefined ? raw.width : raw.w);
  const height = Number(raw.height !== undefined ? raw.height : raw.h);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function mapNormalizedToTargetPx(nx, ny, rect) {
  const b = sanitizeBounds(rect);
  if (!b) return null;
  const cx = Math.max(0, Math.min(1, Number(nx)));
  const cy = Math.max(0, Math.min(1, Number(ny)));
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return {
    x: Math.round(b.x + cx * Math.max(0, b.width - 1)),
    y: Math.round(b.y + cy * Math.max(0, b.height - 1)),
  };
}

class ExtTouchInputBridge {
  constructor({ helperPath = '', spawnFn = spawn, onLog = () => {} } = {}) {
    this.helperPath = resolveStylusHelperPath(helperPath);
    this._spawn = spawnFn;
    this._onLog = typeof onLog === 'function' ? onLog : () => {};
    this._child = null;
    this._lineBuf = '';
    this._winRectCache = new Map(); // hwnd -> { rect, ts }
    this._pendingRects = new Map(); // hwnd -> Array<{ resolve, timer }>
    this._touchQueue = Promise.resolve();
  }

  _ensureChild() {
    if (this._child && !this._child.killed && this._child.stdin && this._child.stdin.writable) {
      return true;
    }
    if (!this.helperPath || !fs.existsSync(this.helperPath)) {
      return false;
    }
    try {
      const child = this._spawn(this.helperPath, ['mouse-bridge'], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      this._child = child;
      this._lineBuf = '';
      if (child.stdout) {
        child.stdout.on('data', (chunk) => {
          if (this._child !== child) return;
          this._lineBuf += chunk.toString('utf8');
          let idx;
          while ((idx = this._lineBuf.indexOf('\n')) !== -1) {
            const line = this._lineBuf.slice(0, idx).trim();
            this._lineBuf = this._lineBuf.slice(idx + 1);
            if (!line) continue;
            try {
              const msg = JSON.parse(line);
              if (msg && msg.event === 'winrect') {
                const hwnd = Number(msg.hwnd) || 0;
                const rect = msg.ok ? sanitizeBounds({ x: msg.x, y: msg.y, w: msg.w, h: msg.h }) : null;
                if (rect && hwnd > 0) {
                  this._winRectCache.set(hwnd, { rect, ts: Date.now() });
                }
                const waiters = this._pendingRects.get(hwnd);
                if (waiters && waiters.length) {
                  this._pendingRects.delete(hwnd);
                  for (const w of waiters) {
                    clearTimeout(w.timer);
                    w.resolve(rect);
                  }
                }
              }
            } catch (_) {}
          }
        });
      }
      child.on('error', (err) => {
        if (this._child !== child) return;
        this._onLog('warn', `ADB 扩展屏触控桥接异常: ${err.message}`);
      });
      child.on('exit', () => {
        if (this._child === child) this._child = null;
        this._flushPending(null);
      });
      return true;
    } catch (err) {
      this._onLog('warn', `启动 ADB 扩展屏触控桥接失败: ${err.message}`);
      return false;
    }
  }

  _writeLine(line) {
    if (!this._ensureChild()) return false;
    try {
      this._child.stdin.write(`${line}\n`);
      return true;
    } catch (_) {
      return false;
    }
  }

  _flushPending(val) {
    for (const waiters of this._pendingRects.values()) {
      for (const w of waiters) {
        clearTimeout(w.timer);
        w.resolve(val);
      }
    }
    this._pendingRects.clear();
  }

  _queryWinRect(hwnd) {
    if (!hwnd || !this._ensureChild()) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const list = this._pendingRects.get(hwnd);
        if (list) {
          const next = list.filter((it) => it.resolve !== resolve);
          if (next.length) this._pendingRects.set(hwnd, next);
          else this._pendingRects.delete(hwnd);
        }
        resolve(null);
      }, 500);
      if (typeof timer.unref === 'function') timer.unref();
      if (!this._pendingRects.has(hwnd)) this._pendingRects.set(hwnd, []);
      this._pendingRects.get(hwnd).push({ resolve, timer });
      if (!this._writeLine(`WINRECT ${hwnd}`)) {
        clearTimeout(timer);
        this._pendingRects.delete(hwnd);
        resolve(null);
      }
    });
  }

  async resolveRect(session, { forceRefresh = false } = {}) {
    if (!session) return null;
    const hwnd = Number(session.windowHwnd) || parseWindowHwndFromSourceId(session.sourceId);
    if (hwnd > 0) {
      const cached = this._winRectCache.get(hwnd);
      if (!forceRefresh && cached && Date.now() - cached.ts < 300) {
        return cached.rect;
      }
      const fresh = await this._queryWinRect(hwnd);
      if (fresh) return fresh;
      if (cached && cached.rect) return cached.rect;
    }
    return sanitizeBounds(session.targetBounds);
  }

  handleTouchEvent(slot, session, evt) {
    const run = this._touchQueue.then(
      () => this._processTouchEvent(slot, session, evt),
      () => this._processTouchEvent(slot, session, evt)
    );
    this._touchQueue = run.catch(() => false);
    return run;
  }

  async _processTouchEvent(_slot, session, evt) {
    if (!session || !session.allowTouch || !evt || typeof evt !== 'object') return false;
    const action = String(evt.action || '').trim().toLowerCase();
    if (!action) return false;

    const refresh = action === 'down' || action === 'wheel' || action === 'hwheel' || action === 'click' || action === 'rightclick';
    const rect = await this.resolveRect(session, { forceRefresh: refresh && Number(session.windowHwnd) > 0 });
    const pt = mapNormalizedToTargetPx(evt.x, evt.y, rect);
    if (!pt) return false;

    const button = (evt.button === 'right' || evt.button === 'middle') ? evt.button : 'left';
    if (action === 'move') {
      return this._writeLine(`MOVE ${pt.x} ${pt.y}`);
    }
    if (action === 'down') {
      return this._writeLine(`DOWN ${pt.x} ${pt.y} ${button}`);
    }
    if (action === 'up') {
      return this._writeLine(`UP ${pt.x} ${pt.y} ${button}`);
    }
    if (action === 'click') {
      const ok1 = this._writeLine(`DOWN ${pt.x} ${pt.y} ${button}`);
      const ok2 = this._writeLine(`UP ${pt.x} ${pt.y} ${button}`);
      return ok1 && ok2;
    }
    if (action === 'rightclick') {
      const ok1 = this._writeLine(`DOWN ${pt.x} ${pt.y} right`);
      const ok2 = this._writeLine(`UP ${pt.x} ${pt.y} right`);
      return ok1 && ok2;
    }
    if (action === 'wheel' || action === 'hwheel') {
      const delta = Math.max(-1200, Math.min(1200, Math.round(Number(evt.delta) || 0)));
      if (!delta) return false;
      return this._writeLine(`${action === 'hwheel' ? 'HWHEEL' : 'WHEEL'} ${pt.x} ${pt.y} ${delta}`);
    }
    return false;
  }

  stop() {
    this._flushPending(null);
    this._winRectCache.clear();
    const child = this._child;
    this._child = null;
    this._lineBuf = '';
    if (!child) return;
    try {
      if (child.stdin && child.stdin.writable) {
        child.stdin.end('QUIT\n');
      }
    } catch (_) {}
    const killTimer = setTimeout(() => {
      try {
        if (!child.killed) child.kill();
      } catch (_) {}
    }, 400);
    if (typeof killTimer.unref === 'function') killTimer.unref();
  }
}

module.exports = {
  parseWindowHwndFromSourceId,
  sanitizeBounds,
  mapNormalizedToTargetPx,
  ExtTouchInputBridge,
};
