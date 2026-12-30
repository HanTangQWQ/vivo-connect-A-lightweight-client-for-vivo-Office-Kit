'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ACTION_TTL_MS = 10 * 60 * 1000;
const MAX_READ_TEXT_BYTES = 128 * 1024;
const MAX_SESSION_MESSAGES = 48;
const MAX_PERSISTED_SESSIONS = 50;
const MAX_DISPLAY_ITEMS = 120;
const MAX_PERSISTED_ACTIONS = 200;
const DEFAULT_SESSION_TITLE = '新对话';
const OFFICIAL_UPLOAD_DIR = '/Download/vivo办公套件';

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.csv', '.log', '.js', '.mjs', '.cjs',
  '.ts', '.tsx', '.jsx', '.html', '.htm', '.css', '.xml', '.yml', '.yaml', '.ini', '.conf',
]);

const MEDIA_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.bmp',
  '.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v',
]);

const BLOCKED_BASENAMES = new Set([
  'ai-config.json',
  'ai-sessions.json',
  'app-prefs.json',
  'account.json',
  'saved-devices.json',
  'relay-config.json',
  '.env',
  '.npmrc',
  '.netrc',
  '.git-credentials',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
]);

const BLOCKED_FILE_PATTERNS = [/^\.env(\..+)?$/i, /\.(pem|key|p12|pfx)$/i];

const BLOCKED_PATH_PARTS = new Set(['.ssh', '.gnupg', '.aws']);

const NOTE_ATTACHMENT_RE = /<(?:img|video|audio|vnote-image|vnote-audio2?|vnote-video|vnote-doc|vnote-share|vnote-hdw)\b|vnote-media|data-attachment/i;

function noteHasAttachments(note, rawHtml = '') {
  const html = String(rawHtml || (note && (note.content || note.text)) || '');
  if (NOTE_ATTACHMENT_RE.test(html)) return true;
  if (note && Array.isArray(note.resources) && note.resources.length > 0) return true;
  return false;
}

function getUrlOriginSafe(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    return new URL(s).origin.toLowerCase();
  } catch (_) {
    return '';
  }
}

function validateLlmBaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch (_) {
    throw new Error('AI API Base URL 格式非法');
  }
  const proto = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (proto !== 'https:' && !(proto === 'http:' && isLoopback)) {
    throw new Error('AI API Base URL 仅允许使用 HTTPS（或本地回环 HTTP）');
  }
  if (/^169\.254\./.test(host) || /^fe80:/i.test(host)) {
    throw new Error('AI API Base URL 禁止指向链路本地 / 元数据地址');
  }
  return parsed.toString();
}

function normalizeChatCompletionsUrl(baseUrl) {
  const raw = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  if (/\/chat\/completions$/i.test(raw)) return raw;
  if (/\/v\d+(?:beta\d*)?$/i.test(raw)) return `${raw}/chat/completions`;
  return `${raw}/v1/chat/completions`;
}

function maskApiKey(key, demoMode = false) {
  if (demoMode) return key ? '••••••••' : '';
  const s = String(key || '');
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}••••`;
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function clampNumber(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeDirList(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input) {
    const s = String(item || '').trim();
    if (!s) continue;
    const resolved = path.resolve(s);
    if (!out.includes(resolved)) out.push(resolved);
  }
  return out;
}

class AiConfigStore {
  constructor({ configPath = '' } = {}) {
    this.configPath = configPath || '';
    this.config = this._load();
  }

  _normalize(raw) {
    const obj = raw && typeof raw === 'object' ? raw : {};
    return {
      baseUrl: String(obj.baseUrl || '').trim().replace(/\/+$/, ''),
      apiKey: String(obj.apiKey || '').trim(),
      model: String(obj.model || '').trim(),
      temperature: clampNumber(obj.temperature, 0, 1.5, 0.4),
      maxToolSteps: Math.round(clampNumber(obj.maxToolSteps, 1, 10, 6)),
      allowedPcDirs: normalizeDirList(obj.allowedPcDirs),
    };
  }

  _load() {
    if (!this.configPath) return this._normalize({});
    try {
      if (!fs.existsSync(this.configPath)) return this._normalize({});
      return this._normalize(JSON.parse(fs.readFileSync(this.configPath, 'utf8')));
    } catch (_) {
      return this._normalize({});
    }
  }

  _save() {
    if (!this.configPath) return;
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
  }

  getRaw() {
    return {
      ...this.config,
      allowedPcDirs: [...(this.config.allowedPcDirs || [])],
    };
  }

  getPublic({ demoMode = false, defaultPcDirs = [] } = {}) {
    const cfg = this.config;
    return {
      baseUrl: demoMode ? '' : cfg.baseUrl,
      hasApiKey: Boolean(cfg.apiKey),
      apiKeyMasked: maskApiKey(cfg.apiKey, demoMode),
      model: cfg.model,
      temperature: cfg.temperature,
      maxToolSteps: cfg.maxToolSteps,
      allowedPcDirs: demoMode ? [] : [...(cfg.allowedPcDirs || [])],
      defaultPcDirs: demoMode ? [] : [...(defaultPcDirs || [])],
      demoMode: Boolean(demoMode),
    };
  }

  update(patch) {
    const src = patch && typeof patch === 'object' ? patch : {};
    const next = { ...this.config, allowedPcDirs: [...(this.config.allowedPcDirs || [])] };
    const prevOrigin = getUrlOriginSafe(this.config.baseUrl);
    if (src.baseUrl !== undefined) {
      next.baseUrl = String(src.baseUrl || '').trim().replace(/\/+$/, '');
    }
    const nextOrigin = getUrlOriginSafe(next.baseUrl);
    const explicitApiKey = src.apiKey !== undefined && String(src.apiKey).trim() !== '';
    if (src.clearApiKey === true) {
      next.apiKey = '';
    } else if (explicitApiKey) {
      next.apiKey = String(src.apiKey).trim();
    } else if (src.baseUrl !== undefined && prevOrigin && nextOrigin !== prevOrigin) {
      next.apiKey = '';
    }
    if (src.model !== undefined) {
      next.model = String(src.model || '').trim();
    }
    if (src.temperature !== undefined) {
      next.temperature = clampNumber(src.temperature, 0, 1.5, next.temperature);
    }
    if (src.maxToolSteps !== undefined) {
      next.maxToolSteps = Math.round(clampNumber(src.maxToolSteps, 1, 10, next.maxToolSteps));
    }
    if (src.allowedPcDirs !== undefined) {
      next.allowedPcDirs = normalizeDirList(src.allowedPcDirs);
    }
    this.config = this._normalize(next);
    this._save();
    return this.getRaw();
  }
}

function isSubPath(target, root) {
  const norm = (p) => {
    const r = path.resolve(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  const t = norm(target);
  const r = norm(root);
  if (t === r) return true;
  const prefix = r.endsWith(path.sep) ? r : r + path.sep;
  return t.startsWith(prefix);
}

function formatByteSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDateTimeLocal(ts) {
  const d = new Date(Number(ts) || Date.now());
  if (Number.isNaN(d.getTime())) return String(ts || '');
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function parseDateTimeInput(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw || '').trim();
  if (!s) return NaN;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return s.length === 10 ? n * 1000 : n;
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function safeJsonParse(str, fallback = {}) {
  try {
    return JSON.parse(str);
  } catch (_) {
    return fallback;
  }
}

function redactObjectForDemo(statusObj) {
  if (!statusObj || typeof statusObj !== 'object') return statusObj;
  const copy = JSON.parse(JSON.stringify(statusObj));
  if (copy.account) {
    copy.account = { loggedIn: Boolean(copy.account.loggedIn), demoMasked: true };
  }
  if (Array.isArray(copy.devices)) {
    copy.devices = copy.devices.map((d, idx) => ({
      slot: d.slot,
      type: d.type,
      status: d.status,
      name: d.type === 'pad' ? `演示平板 ${idx + 1}` : `演示手机 ${idx + 1}`,
      batteryLevel: d.batteryLevel,
      storage: d.storage,
    }));
  }
  if (copy.earbuds && copy.earbuds.connected && !copy.earbuds.isDemo) {
    copy.earbuds = { ...copy.earbuds, name: '蓝牙耳机', mac: undefined };
  }
  return copy;
}

class AiAssistantService {
  constructor({
    configPath = '',
    sessionsPath = '',
    appPrefs = null,
    getAppStatus = null,
    performGlobalSearch = null,
    notesManager = null,
    calendarManager = null,
    recorderManager = null,
    fileManager = null,
    adbManager = null,
    getTargetConnector = null,
    resolveSlotAdbSerial = null,
    getReceiveDir = null,
    broadcastSse = null,
    upsertTransferProgress = null,
    broadcastFmChanged = null,
    vnoteHtmlToMarkdown = null,
    markdownToVnoteHtml = null,
    featureActions = null,
    fetchImpl = null,
  } = {}) {
    this.configStore = new AiConfigStore({ configPath });
    this.sessionsPath = sessionsPath || (configPath ? path.join(path.dirname(configPath), 'ai-sessions.json') : '');
    this.appPrefs = appPrefs;
    this.getAppStatus = getAppStatus;
    this.performGlobalSearch = performGlobalSearch;
    this.notesManager = notesManager;
    this.calendarManager = calendarManager;
    this.recorderManager = recorderManager;
    this.fileManager = fileManager;
    this.adbManager = adbManager;
    this.getTargetConnector = getTargetConnector;
    this.resolveSlotAdbSerial = resolveSlotAdbSerial;
    this.getReceiveDir = getReceiveDir;
    this.broadcastSse = typeof broadcastSse === 'function' ? broadcastSse : () => {};
    this.upsertTransferProgress = typeof upsertTransferProgress === 'function' ? upsertTransferProgress : () => {};
    this.broadcastFmChanged = typeof broadcastFmChanged === 'function' ? broadcastFmChanged : () => {};
    this.vnoteHtmlToMarkdown = typeof vnoteHtmlToMarkdown === 'function' ? vnoteHtmlToMarkdown : (h) => ({ markdown: String(h || '').replace(/<[^>]+>/g, '') });
    this.markdownToVnoteHtml = typeof markdownToVnoteHtml === 'function' ? markdownToVnoteHtml : (m) => `<p>${String(m || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</p>`;
    this.featureActions = featureActions || {};
    this.fetchImpl = fetchImpl || ((url, opts) => globalThis.fetch(url, opts));
    this.sessions = new Map();
    this.pendingActions = new Map();
    this.activeControllers = new Map();
    this.tools = this._buildTools();
    this._loadSessions();
  }

  isDemoMode() {
    try {
      return Boolean(this.appPrefs && this.appPrefs.get().demoMode);
    } catch (_) {
      return false;
    }
  }

  getDefaultPcDirs() {
    const home = os.homedir();
    const candidates = [
      path.join(home, 'Desktop'),
      path.join(home, 'Downloads'),
      path.join(home, 'Documents'),
    ];
    try {
      const recv = typeof this.getReceiveDir === 'function' ? this.getReceiveDir() : '';
      if (recv) candidates.push(recv);
    } catch (_) {}
    return normalizeDirList(candidates);
  }

  getAllowedPcDirs() {
    const cfg = this.configStore.getRaw();
    return normalizeDirList([...this.getDefaultPcDirs(), ...(cfg.allowedPcDirs || [])]);
  }

  getPublicConfig() {
    return this.configStore.getPublic({
      demoMode: this.isDemoMode(),
      defaultPcDirs: this.getDefaultPcDirs(),
    });
  }

  updateConfig(patch) {
    this.configStore.update(patch);
    return this.getPublicConfig();
  }

  resolveAllowedPcPath(inputPath, { mustExist = false } = {}) {
    const raw = String(inputPath || '').trim();
    if (!raw) throw new Error('文件路径不能为空');
    const home = os.homedir();
    const recvDir = (() => {
      try { return typeof this.getReceiveDir === 'function' ? this.getReceiveDir() : ''; } catch (_) { return ''; }
    })();

    let expanded = raw.replace(/\//g, path.sep);
    const aliasMap = [
      ['桌面', path.join(home, 'Desktop')],
      ['desktop', path.join(home, 'Desktop')],
      ['下载', path.join(home, 'Downloads')],
      ['downloads', path.join(home, 'Downloads')],
      ['文档', path.join(home, 'Documents')],
      ['documents', path.join(home, 'Documents')],
      ['接收目录', recvDir || path.join(home, 'Downloads')],
    ];
    for (const [alias, target] of aliasMap) {
      if (expanded.toLowerCase() === alias.toLowerCase()) {
        expanded = target;
        break;
      }
      if (expanded.toLowerCase().startsWith(alias.toLowerCase() + path.sep)) {
        expanded = path.join(target, expanded.slice(alias.length + 1));
        break;
      }
    }

    const resolveWithClosestRealpath = (p) => {
      try {
        return fs.realpathSync(p);
      } catch (_) {
        const tail = [];
        let cur = p;
        while (true) {
          const parent = path.dirname(cur);
          if (parent === cur) return p;
          tail.unshift(path.basename(cur));
          cur = parent;
          try {
            const realBase = fs.realpathSync(cur);
            return path.join(realBase, ...tail);
          } catch (_) {
            // keep climbing
          }
        }
      }
    };

    const resolved = path.resolve(expanded);
    const realTarget = resolveWithClosestRealpath(resolved);
    const checkBlocked = (candidate) => {
      const parts = candidate.split(path.sep).map((s) => s.toLowerCase());
      const base = path.basename(candidate).toLowerCase();
      if (BLOCKED_BASENAMES.has(base) || BLOCKED_FILE_PATTERNS.some((re) => re.test(base))) {
        throw new Error(`出于安全原因，禁止访问应用敏感配置文件：${path.basename(candidate)}`);
      }
      if (parts.some((p) => BLOCKED_PATH_PARTS.has(p))) {
        throw new Error('出于安全原因，禁止访问密钥或凭据目录');
      }
      if (process.platform === 'win32') {
        const lower = candidate.toLowerCase();
        if (lower.startsWith('c:\\windows\\') || lower === 'c:\\windows' || lower.startsWith('c:\\program files')) {
          throw new Error('出于安全原因，禁止访问系统目录');
        }
      }
    };
    checkBlocked(resolved);
    checkBlocked(realTarget);

    const allowedRoots = this.getAllowedPcDirs().map((root) => resolveWithClosestRealpath(path.resolve(root)));
    const allowed = allowedRoots.some((root) => isSubPath(realTarget, root));
    if (!allowed) {
      throw new Error(`路径不在允许访问的电脑目录范围内：${resolved}。请先在 AI 设置中添加该目录。`);
    }
    if (mustExist && !fs.existsSync(realTarget)) {
      throw new Error(`文件或目录不存在：${resolved}`);
    }
    return realTarget;
  }

  _requireConnectedPhone(slot = 'phone') {
    const effSlot = String(slot || 'phone').trim() || 'phone';
    const conn = typeof this.getTargetConnector === 'function' ? this.getTargetConnector(effSlot) : null;
    if (!conn || conn.status !== 'connected') {
      throw new Error(`设备（${effSlot}）当前未连接，请先在连接中心建立连接`);
    }
    const adbSerial = typeof this.resolveSlotAdbSerial === 'function' ? this.resolveSlotAdbSerial(effSlot, conn) : '';
    return { slot: effSlot, conn, adbSerial };
  }

  _buildSystemPrompt() {
    const now = new Date();
    const weekDays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    const p = (n) => String(n).padStart(2, '0');
    const tzOffsetMin = -now.getTimezoneOffset();
    const tzSign = tzOffsetMin >= 0 ? '+' : '-';
    const tzH = p(Math.floor(Math.abs(tzOffsetMin) / 60));
    const tzM = p(Math.abs(tzOffsetMin) % 60);
    const nowStr = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())} ${weekDays[now.getDay()]} (UTC${tzSign}${tzH}:${tzM})`;
    const demoNote = this.isDemoMode()
      ? '\n注意：当前处于【演示模式】，真实设备名、账号与非演示耳机 MAC 已脱敏，所有真实写入/删除/开关操作（除关闭演示模式外）均会被系统拦截。'
      : '';

    return `你是 vivo 轻连（跨端办公套件）的桌面端 AI 助手。
当前本地时间：${nowStr}${demoNote}

工作原则（非常重要）：
1. 任何涉及状态查询、文件浏览、日程/笔记/录音查找时，先调用只读工具获取真实数据，不要猜测文件路径或 guid。
2. 任何涉及功能开关、创建/重命名/删除电脑或手机文件、跨端传输、相册上传、笔记增删改、日程增删改的操作工具，服务端都会强制暂停并弹出确认卡片，由用户手动点击「确认执行」或「拒绝取消」后才会真正执行。
3. 在发起操作工具前，请确保参数准确完整；不要伪造已经执行的结果。如果用户拒绝了某个操作，尊重用户决定并简洁说明。
4. 相册上传默认目标目录为 ${OFFICIAL_UPLOAD_DIR}（与官方 vivo 办公套件一致），除非用户明确指定其他手机目录。
5. 编辑笔记时统一使用 Markdown（不要手写 VNote HTML），并优先使用 append 追加模式保护现有附件；不要尝试修改手写笔记或加锁笔记。
6. 回答简洁清晰，优先使用中文。`;
  }

  _buildTools() {
    const svc = this;
    return [
      // ===== READ-ONLY TOOLS (auto-executed) =====
      {
        name: 'get_app_status',
        safety: 'read',
        description: '获取当前已连接设备状态、电量/存储、功能开关状态（投屏/剪贴板/键鼠/电脑模式/摄像头/虚拟磁盘/耳机/演示模式）以及允许访问的电脑目录。',
        parameters: { type: 'object', properties: {} },
        async execute() {
          const raw = typeof svc.getAppStatus === 'function' ? svc.getAppStatus() : {};
          const out = {
            ...raw,
            demoMode: svc.isDemoMode(),
            allowedPcDirLabels: svc.isDemoMode() ? ['桌面', '下载', '文档', '接收目录'] : svc.getAllowedPcDirs(),
          };
          return svc.isDemoMode() ? redactObjectForDemo(out) : out;
        },
      },
      {
        name: 'global_search',
        safety: 'read',
        description: '跨模块搜索笔记、云端文档、日历日程、录音及已连接设备文件。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜索关键词' },
            limit: { type: 'integer', description: '每类最多返回条数，默认 8' },
          },
          required: ['query'],
        },
        async execute(args) {
          if (svc.isDemoMode()) return { demoMode: true, results: {}, message: '演示模式下不检索真实数据' };
          if (typeof svc.performGlobalSearch !== 'function') return { ok: false, error: '搜索服务不可用' };
          return svc.performGlobalSearch({
            query: String(args.query || '').trim(),
            limit: Math.max(1, Math.min(20, Number(args.limit) || 8)),
          });
        },
      },
      {
        name: 'list_notes',
        safety: 'read',
        description: '列出原子笔记笔记本和笔记清单（包含 guid、标题、摘要、是否手写/加锁/置顶）。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '可选标题或摘要关键词' },
            limit: { type: 'integer', description: '最多返回条数，默认 20' },
          },
        },
        async execute(args) {
          if (svc.isDemoMode()) return { demoMode: true, notebooks: [], notes: [] };
          if (!svc.notesManager) throw new Error('笔记服务不可用');
          const kw = String(args.keyword || '').trim().toLowerCase();
          const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
          const list = Array.isArray(svc.notesManager.notes) ? svc.notesManager.notes : [];
          const books = Array.isArray(svc.notesManager.notebooks) ? svc.notesManager.notebooks : [];
          const filtered = list
            .filter((n) => !kw || `${n.titleText || n.title || ''} ${n.previewText || ''}`.toLowerCase().includes(kw))
            .slice(0, limit)
            .map((n) => ({
              guid: n.guid,
              title: n.titleText || n.title || '无标题笔记',
              preview: n.previewText || '',
              noteBookGuid: String(n.noteBookGuid || '0'),
              isHandwrite: Boolean(n.isHandwrite || Number(n.type) === 100),
              isLocked: Boolean(n.isLocked || Number(n.encryptType) === 1),
              isPinned: Boolean(n.isPinned || Number(n.stickTop) === 1),
              updateTime: n.updateTime ? formatDateTimeLocal(n.updateTime) : '',
            }));
          return {
            notebooks: books.map((b) => ({ guid: b.guid, name: b.nameNew || b.name || '未命名' })),
            total: list.length,
            notes: filtered,
          };
        },
      },
      {
        name: 'read_note',
        safety: 'read',
        description: '读取指定 guid 的原子笔记全文（自动转为 Markdown）。',
        parameters: {
          type: 'object',
          properties: {
            guid: { type: 'string', description: '笔记 guid' },
          },
          required: ['guid'],
        },
        async execute(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下不读取真实笔记');
          if (!svc.notesManager) throw new Error('笔记服务不可用');
          const note = await svc.notesManager.getNoteDetail(String(args.guid || '').trim());
          const isHandwrite = Boolean(note.isHandwrite || Number(note.type) === 100);
          const isLocked = Boolean(note.isLocked || Number(note.encryptType) === 1);
          const rawHtml = String(note.content || note.text || '');
          const hasAttachments = noteHasAttachments(note, rawHtml);
          const md = isHandwrite || isLocked ? '' : (svc.vnoteHtmlToMarkdown(rawHtml, { title: note.title || '' }).markdown || '');
          return {
            guid: note.guid,
            title: note.title || '无标题笔记',
            noteBookGuid: String(note.noteBookGuid || '0'),
            isHandwrite,
            isLocked,
            hasAttachments,
            markdown: md.slice(0, 12000),
          };
        },
      },
      {
        name: 'list_calendar_events',
        safety: 'read',
        description: '查询日历源与日程列表，可按日期范围（YYYY-MM-DD）或关键词过滤。',
        parameters: {
          type: 'object',
          properties: {
            startDate: { type: 'string', description: '可选起始日期 YYYY-MM-DD' },
            endDate: { type: 'string', description: '可选结束日期 YYYY-MM-DD' },
            keyword: { type: 'string', description: '可选关键词' },
          },
        },
        async execute(args) {
          if (svc.isDemoMode()) return { demoMode: true, calendars: [], events: [] };
          if (!svc.calendarManager) throw new Error('日历服务不可用');
          const cals = Array.isArray(svc.calendarManager.calendars) ? svc.calendarManager.calendars : [];
          const allEvents = Array.isArray(svc.calendarManager.events) ? svc.calendarManager.events : [];
          const startMs = args.startDate ? Date.parse(`${args.startDate}T00:00:00`) : NaN;
          const endMs = args.endDate ? Date.parse(`${args.endDate}T23:59:59`) : NaN;
          const kw = String(args.keyword || '').trim().toLowerCase();
          const events = allEvents
            .filter((ev) => {
              const s = Number(ev.dtStart || ev.startTime || 0);
              const e = Number(ev.dtEnd || s);
              if (Number.isFinite(startMs) && e < startMs) return false;
              if (Number.isFinite(endMs) && s > endMs) return false;
              if (kw && !`${ev.title || ''} ${ev.location || ''} ${ev.description || ''}`.toLowerCase().includes(kw)) return false;
              return true;
            })
            .slice(0, 50)
            .map((ev) => ({
              guid: ev.guid || ev.id,
              calendarId: ev.calendarId || ev.calendarGuid || '',
              title: ev.title || '(无标题)',
              start: formatDateTimeLocal(ev.dtStart || ev.startTime),
              end: formatDateTimeLocal(ev.dtEnd || ev.dtStart || ev.startTime),
              allDay: Boolean(ev.allDay),
              location: ev.location || '',
              rule: ev.rule || '',
              description: String(ev.description || '').slice(0, 200),
            }));
          return {
            calendars: cals.map((c) => ({ id: c.guid || c.calendarId || c.id, name: c.displayName || c.name || '个人' })),
            events,
          };
        },
      },
      {
        name: 'list_recordings',
        safety: 'read',
        description: '列出已同步的录音记录及转写纪要摘要。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '可选关键词' },
            limit: { type: 'integer', description: '最多返回条数，默认 15' },
          },
        },
        async execute(args) {
          if (svc.isDemoMode()) return { demoMode: true, items: [] };
          if (!svc.recorderManager) throw new Error('录音服务不可用');
          const raw = typeof svc.recorderManager.getList === 'function' ? svc.recorderManager.getList() : (svc.recorderManager.items || []);
          const kw = String(args.keyword || '').trim().toLowerCase();
          const limit = Math.max(1, Math.min(30, Number(args.limit) || 15));
          return {
            items: (Array.isArray(raw) ? raw : [])
              .filter((r) => !kw || `${r.title || ''} ${r.fileName || ''} ${r.transcriptText || r.transcript || ''} ${r.summaryText || ''}`.toLowerCase().includes(kw))
              .slice(0, limit)
              .map((r) => ({
                title: r.title || r.fileName || '未命名录音',
                fileName: r.fileName || '',
                source: r.source || 'device',
                category: r.category || 'record',
                size: formatByteSize(r.size || r.fileSize || 0),
                modifiedAt: r.modifiedAt ? formatDateTimeLocal(r.modifiedAt) : '',
                transcriptPreview: String(r.transcriptText || r.transcript || '').slice(0, 500),
                ...(r.summaryText ? { summaryPreview: String(r.summaryText).slice(0, 300) } : {}),
              })),
          };
        },
      },
      {
        name: 'list_pc_files',
        safety: 'read',
        description: '列出允许访问的电脑目录中的文件（支持别名：桌面、下载、文档、接收目录）。',
        parameters: {
          type: 'object',
          properties: {
            dirPath: { type: 'string', description: '目录路径或别名（桌面/下载/文档/接收目录）' },
            keyword: { type: 'string', description: '可选文件名关键词' },
            mediaOnly: { type: 'boolean', description: '是否仅筛选图片和视频文件' },
            limit: { type: 'integer', description: '最多返回条数，默认 40' },
          },
        },
        async execute(args) {
          if (svc.isDemoMode()) return { demoMode: true, items: [], message: '演示模式下不读取真实电脑文件' };
          const dir = svc.resolveAllowedPcPath(args.dirPath || '桌面', { mustExist: true });
          const stat = await fs.promises.stat(dir);
          if (!stat.isDirectory()) throw new Error(`指定路径不是目录：${dir}`);
          const kw = String(args.keyword || '').trim().toLowerCase();
          const mediaOnly = Boolean(args.mediaOnly);
          const limit = Math.max(1, Math.min(100, Number(args.limit) || 40));
          const entries = await fs.promises.readdir(dir, { withFileTypes: true });
          const items = [];
          for (const ent of entries) {
            if (BLOCKED_BASENAMES.has(ent.name.toLowerCase())) continue;
            if (kw && !ent.name.toLowerCase().includes(kw)) continue;
            const full = path.join(dir, ent.name);
            const isDir = ent.isDirectory();
            const ext = path.extname(ent.name).toLowerCase();
            if (mediaOnly && (isDir || !MEDIA_EXTENSIONS.has(ext))) continue;
            let size = 0;
            let mtime = '';
            try {
              const st = await fs.promises.stat(full);
              size = st.size;
              mtime = formatDateTimeLocal(st.mtimeMs);
            } catch (_) {}
            items.push({ name: ent.name, path: full, isDir, size: isDir ? 0 : size, sizeText: isDir ? '目录' : formatByteSize(size), modifiedAt: mtime });
            if (items.length >= limit) break;
          }
          return { dir, count: items.length, items };
        },
      },
      {
        name: 'read_pc_text_file',
        safety: 'read',
        description: '读取允许访问目录中的小体积纯文本文件内容（最大 128 KB）。',
        parameters: {
          type: 'object',
          properties: {
            filePath: { type: 'string', description: '文件路径' },
          },
          required: ['filePath'],
        },
        async execute(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下不读取真实电脑文件');
          const filePath = svc.resolveAllowedPcPath(args.filePath, { mustExist: true });
          const ext = path.extname(filePath).toLowerCase();
          if (!TEXT_EXTENSIONS.has(ext)) {
            throw new Error(`仅支持读取纯文本文件（不支持 ${ext || '无后缀'}）`);
          }
          const st = await fs.promises.stat(filePath);
          if (!st.isFile()) throw new Error('目标不是普通文件');
          if (st.size > MAX_READ_TEXT_BYTES) {
            throw new Error(`文件过大（${formatByteSize(st.size)}），超过 128 KB 读取限制`);
          }
          const content = await fs.promises.readFile(filePath, 'utf8');
          return { path: filePath, size: st.size, content };
        },
      },
      {
        name: 'list_phone_files',
        safety: 'read',
        description: '列出已连接手机或平板指定目录的文件列表。',
        parameters: {
          type: 'object',
          properties: {
            slot: { type: 'string', description: '设备槽位，默认 phone（平板为 pad）' },
            dirPath: { type: 'string', description: '手机目录路径，默认 /Download/vivo办公套件' },
          },
        },
        async execute(args) {
          if (svc.isDemoMode()) return { demoMode: true, items: [], message: '演示模式下不读取真实手机文件' };
          const { slot, conn, adbSerial } = svc._requireConnectedPhone(args.slot || 'phone');
          const dirPath = String(args.dirPath || OFFICIAL_UPLOAD_DIR).trim();
          const res = await svc.fileManager.listFiles(conn, {
            path: dirPath,
            type: 'REQUEST_POSTS_FILELIST',
            pageIndex: 0,
            pageNumber: 50,
            adbManager: svc.adbManager,
            adbSerial,
          });
          const items = (res && Array.isArray(res.items) ? res.items : []).slice(0, 50).map((it) => ({
            name: it.fileName || it.name || '',
            path: it.savePath || it.path || '',
            isDir: Boolean(it.isDirectory || it.isDir || it.fileType === 1),
            size: Number(it.fileSize || it.size || 0),
          }));
          return { slot, dirPath, count: items.length, items };
        },
      },
      {
        name: 'search_phone_files',
        safety: 'read',
        description: '按关键词搜索已连接手机或平板中的文件。',
        parameters: {
          type: 'object',
          properties: {
            slot: { type: 'string', description: '设备槽位，默认 phone' },
            keyword: { type: 'string', description: '搜索关键词' },
          },
          required: ['keyword'],
        },
        async execute(args) {
          if (svc.isDemoMode()) return { demoMode: true, items: [] };
          const { slot, conn, adbSerial } = svc._requireConnectedPhone(args.slot || 'phone');
          const res = await svc.fileManager.searchFiles(conn, String(args.keyword || '').trim(), 30, {
            adbManager: svc.adbManager,
            adbSerial,
          });
          const items = (res && Array.isArray(res.items) ? res.items : []).slice(0, 30).map((it) => ({
            name: it.fileName || it.name || '',
            path: it.savePath || it.path || '',
            isDir: Boolean(it.isDirectory || it.isDir || it.fileType === 1),
            size: Number(it.fileSize || it.size || 0),
          }));
          return { slot, keyword: args.keyword, count: items.length, items };
        },
      },

      // ===== ACTION TOOLS (ALWAYS require explicit user confirmation!) =====
      {
        name: 'toggle_feature',
        safety: 'action',
        description: '开启或关闭软件功能（投屏/剪贴板同步/键鼠协同/电脑模式/共享摄像头/虚拟磁盘/演示模式/投屏置顶）。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: {
            feature: {
              type: 'string',
              enum: ['mirror', 'clipboard', 'keymouse', 'pcmode', 'camera', 'drive', 'demo_mode', 'mirror_always_on_top'],
            },
            enabled: { type: 'boolean' },
            slot: { type: 'string', description: '目标设备槽位，默认 phone' },
          },
          required: ['feature', 'enabled'],
        },
        async prepare(args) {
          const featureLabels = {
            mirror: '屏幕投屏',
            clipboard: '剪贴板同步',
            keymouse: '键鼠协同',
            pcmode: '手机端电脑模式',
            camera: '共享摄像头',
            drive: '虚拟磁盘挂载',
            demo_mode: '全局演示模式',
            mirror_always_on_top: '投屏窗口置顶',
          };
          const feature = String(args.feature || '');
          if (!featureLabels[feature]) throw new Error(`不支持的功能项：${feature}`);
          const enabled = Boolean(args.enabled);
          const slot = String(args.slot || 'phone').trim() || 'phone';
          if (svc.isDemoMode() && feature !== 'demo_mode') {
            throw new Error('当前处于演示模式，已拦截真实功能控制操作');
          }
          return {
            title: `${enabled ? '开启' : '关闭'}${featureLabels[feature]}`,
            summary: `将${enabled ? '开启' : '关闭'}「${featureLabels[feature]}」`,
            risk: 'low',
            details: [
              { label: '功能', value: featureLabels[feature] },
              { label: '目标状态', value: enabled ? '开启' : '关闭' },
              ...(slot && !['demo_mode', 'mirror_always_on_top'].includes(feature) ? [{ label: '目标设备', value: slot }] : []),
            ],
            normalizedArgs: { feature, enabled, slot },
          };
        },
        async execute(args) {
          const fn = svc.featureActions.toggleFeature;
          if (typeof fn !== 'function') throw new Error('功能开关接口未连接');
          return fn(args);
        },
      },
      {
        name: 'control_earbuds',
        safety: 'action',
        description: '控制已连接蓝牙耳机的降噪模式/档位、EQ 音效、空间音频、游戏模式、佩戴检测或查找耳机响铃。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['noise', 'eq', 'spatial', 'game', 'wear_detection', 'find'] },
            value: { description: '模式代码(number)或开关状态(boolean)' },
            noiseLevel: { type: 'number', description: '可选降噪深度档位代码' },
          },
          required: ['action', 'value'],
        },
        async prepare(args) {
          const labels = { noise: '降噪控制', eq: 'EQ 音效', spatial: '空间音频', game: '游戏低延迟', wear_detection: '佩戴检测', find: '查找耳机响铃' };
          const action = String(args.action || '');
          if (!labels[action]) throw new Error(`不支持的耳机指令：${action}`);
          if (svc.isDemoMode()) throw new Error('当前处于演示模式，已拦截耳机控制操作');
          return {
            title: `耳机控制 · ${labels[action]}`,
            summary: `向当前已连接耳机发送「${labels[action]}」指令`,
            risk: 'low',
            details: [
              { label: '操作', value: labels[action] },
              { label: '参数值', value: String(args.value) },
              ...(args.noiseLevel !== undefined ? [{ label: '降噪档位', value: String(args.noiseLevel) }] : []),
            ],
            normalizedArgs: { action, value: args.value, noiseLevel: args.noiseLevel },
          };
        },
        async execute(args) {
          const fn = svc.featureActions.controlEarbuds;
          if (typeof fn !== 'function') throw new Error('耳机控制接口未连接');
          return fn(args);
        },
      },
      {
        name: 'pc_mkdir',
        safety: 'action',
        description: '在允许访问的电脑目录中新建文件夹。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: { dirPath: { type: 'string', description: '新文件夹路径' } },
          required: ['dirPath'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止修改电脑文件');
          const resolved = svc.resolveAllowedPcPath(args.dirPath, { mustExist: false });
          return {
            title: '新建电脑文件夹',
            summary: `将在电脑上创建文件夹`,
            risk: 'medium',
            details: [{ label: '目标路径', value: resolved }],
            normalizedArgs: { dirPath: resolved },
          };
        },
        async execute(args) {
          await fs.promises.mkdir(args.dirPath, { recursive: true });
          return { created: true, dirPath: args.dirPath };
        },
      },
      {
        name: 'pc_rename',
        safety: 'action',
        description: '重命名或移动允许访问目录中的电脑文件/文件夹。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: {
            oldPath: { type: 'string', description: '原路径' },
            newPath: { type: 'string', description: '新路径（若不含路径分隔符则视为同目录重命名）' },
          },
          required: ['oldPath', 'newPath'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止修改电脑文件');
          const oldResolved = svc.resolveAllowedPcPath(args.oldPath, { mustExist: true });
          const rawNew = String(args.newPath || '').trim();
          const newCandidate = rawNew.includes('/') || rawNew.includes('\\')
            ? rawNew
            : path.join(path.dirname(oldResolved), rawNew);
          const newResolved = svc.resolveAllowedPcPath(newCandidate, { mustExist: false });
          if (fs.existsSync(newResolved)) throw new Error(`目标路径已存在：${newResolved}`);
          return {
            title: '重命名 / 移动电脑文件',
            summary: '确认后将重命名或移动以下电脑项目',
            risk: 'high',
            details: [
              { label: '原路径', value: oldResolved },
              { label: '新路径', value: newResolved },
            ],
            normalizedArgs: { oldPath: oldResolved, newPath: newResolved },
          };
        },
        async execute(args) {
          await fs.promises.rename(args.oldPath, args.newPath);
          return { renamed: true, oldPath: args.oldPath, newPath: args.newPath };
        },
      },
      {
        name: 'pc_delete',
        safety: 'action',
        description: '删除允许访问目录中的电脑文件或文件夹（高危操作，需用户明确确认）。',
        parameters: {
          type: 'object',
          properties: {
            targetPath: { type: 'string', description: '要删除的文件或文件夹路径' },
          },
          required: ['targetPath'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止删除电脑文件');
          const resolved = svc.resolveAllowedPcPath(args.targetPath, { mustExist: true });
          const roots = svc.getAllowedPcDirs();
          if (roots.some((r) => path.resolve(r).toLowerCase() === resolved.toLowerCase())) {
            throw new Error('禁止删除整个根目录');
          }
          const st = await fs.promises.stat(resolved);
          return {
            title: st.isDirectory() ? '⚠️ 永久删除电脑文件夹' : '⚠️ 永久删除电脑文件',
            summary: '将从电脑永久删除以下项目，操作不可撤销！',
            risk: 'high',
            details: [
              { label: '路径', value: resolved },
              { label: '类型', value: st.isDirectory() ? '文件夹（含内部所有内容）' : '文件' },
              ...(st.isFile() ? [{ label: '大小', value: formatByteSize(st.size) }] : []),
            ],
            normalizedArgs: { targetPath: resolved },
          };
        },
        async execute(args) {
          await fs.promises.rm(args.targetPath, { recursive: true, force: false });
          return { deleted: true, targetPath: args.targetPath };
        },
      },
      {
        name: 'phone_mkdir',
        safety: 'action',
        description: '在已连接手机或平板上新建文件夹。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: {
            slot: { type: 'string', description: '设备槽位，默认 phone' },
            dirPath: { type: 'string', description: '手机上的目标目录路径' },
          },
          required: ['dirPath'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止操作真实手机文件');
          const { slot } = svc._requireConnectedPhone(args.slot || 'phone');
          const dirPath = String(args.dirPath || '').trim();
          if (!dirPath) throw new Error('目录路径不能为空');
          return {
            title: '新建手机文件夹',
            summary: `将在设备（${slot}）创建文件夹`,
            risk: 'medium',
            details: [
              { label: '目标设备', value: slot },
              { label: '目录路径', value: dirPath },
            ],
            normalizedArgs: { slot, dirPath },
          };
        },
        async execute(args) {
          const { conn, adbSerial } = svc._requireConnectedPhone(args.slot);
          const result = await svc.fileManager.createDirectory(conn, args.dirPath, { adbManager: svc.adbManager, adbSerial });
          svc.broadcastFmChanged(args.slot, 'mkdir', { dirPath: args.dirPath });
          return { created: true, result };
        },
      },
      {
        name: 'phone_rename',
        safety: 'action',
        description: '重命名已连接手机或平板上的文件/文件夹。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: {
            slot: { type: 'string', description: '设备槽位，默认 phone' },
            oldPath: { type: 'string', description: '原手机路径' },
            newName: { type: 'string', description: '新文件名' },
          },
          required: ['oldPath', 'newName'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止修改真实手机文件');
          const { slot } = svc._requireConnectedPhone(args.slot || 'phone');
          return {
            title: '重命名手机文件',
            summary: `将重命名设备（${slot}）上的项目`,
            risk: 'high',
            details: [
              { label: '目标设备', value: slot },
              { label: '原路径', value: String(args.oldPath) },
              { label: '新名称', value: String(args.newName) },
            ],
            normalizedArgs: { slot, oldPath: String(args.oldPath).trim(), newName: String(args.newName).trim() },
          };
        },
        async execute(args) {
          const { conn, adbSerial } = svc._requireConnectedPhone(args.slot);
          const result = await svc.fileManager.renameFile(conn, args.oldPath, args.newName, { adbManager: svc.adbManager, adbSerial });
          svc.broadcastFmChanged(args.slot, 'rename', { oldPath: args.oldPath, newName: args.newName });
          return { renamed: true, result };
        },
      },
      {
        name: 'phone_delete',
        safety: 'action',
        description: '删除已连接手机或平板上的文件/文件夹（高危操作，需用户明确确认）。',
        parameters: {
          type: 'object',
          properties: {
            slot: { type: 'string', description: '设备槽位，默认 phone' },
            paths: { type: 'array', items: { type: 'string' }, description: '要删除的手机路径列表' },
          },
          required: ['paths'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止删除真实手机文件');
          const { slot } = svc._requireConnectedPhone(args.slot || 'phone');
          const pathsList = (Array.isArray(args.paths) ? args.paths : []).map((p) => String(p || '').trim()).filter(Boolean);
          if (!pathsList.length) throw new Error('待删除路径列表不能为空');
          return {
            title: '⚠️ 永久删除手机文件',
            summary: `将从设备（${slot}）永久删除以下 ${pathsList.length} 项，操作不可撤销！`,
            risk: 'high',
            details: [
              { label: '目标设备', value: slot },
              ...pathsList.map((p, i) => ({ label: `路径 ${i + 1}`, value: p })),
            ],
            normalizedArgs: { slot, paths: pathsList },
          };
        },
        async execute(args) {
          const { conn, adbSerial } = svc._requireConnectedPhone(args.slot);
          const result = await svc.fileManager.deleteFiles(conn, args.paths, { adbManager: svc.adbManager, adbSerial });
          svc.broadcastFmChanged(args.slot, 'delete', { paths: args.paths });
          return { deleted: true, result };
        },
      },
      {
        name: 'send_pc_file_to_phone',
        safety: 'action',
        description: `将电脑文件发送到已连接手机或平板（默认目录：${OFFICIAL_UPLOAD_DIR}）。需用户确认后执行。`,
        parameters: {
          type: 'object',
          properties: {
            slot: { type: 'string', description: '目标设备槽位，默认 phone' },
            paths: { type: 'array', items: { type: 'string' }, description: '本地文件路径列表' },
            targetDir: { type: 'string', description: `手机目标目录，默认 ${OFFICIAL_UPLOAD_DIR}` },
          },
          required: ['paths'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止执行跨端文件传输');
          const { slot } = svc._requireConnectedPhone(args.slot || 'phone');
          const rawPaths = Array.isArray(args.paths) ? args.paths : [];
          if (!rawPaths.length) throw new Error('请指定至少一个本地文件');
          const resolvedPaths = [];
          let totalBytes = 0;
          for (const p of rawPaths) {
            const rp = svc.resolveAllowedPcPath(p, { mustExist: true });
            const st = await fs.promises.stat(rp);
            if (!st.isFile()) throw new Error(`暂不支持直接发送目录：${rp}`);
            totalBytes += st.size;
            resolvedPaths.push(rp);
          }
          const targetDir = String(args.targetDir || OFFICIAL_UPLOAD_DIR).trim() || OFFICIAL_UPLOAD_DIR;
          return {
            title: '发送电脑文件到手机',
            summary: `将发送 ${resolvedPaths.length} 个文件（共 ${formatByteSize(totalBytes)}）到设备 ${slot}`,
            risk: 'medium',
            details: [
              { label: '目标设备', value: slot },
              { label: '手机目录', value: targetDir },
              { label: '总大小', value: formatByteSize(totalBytes) },
              ...resolvedPaths.map((p, i) => ({ label: `文件 ${i + 1}`, value: p })),
            ],
            normalizedArgs: { slot, paths: resolvedPaths, targetDir },
          };
        },
        async execute(args) {
          const { conn, adbSerial } = svc._requireConnectedPhone(args.slot);
          const taskId = crypto.randomUUID().replace(/-/g, '');
          const devName = (conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || args.slot;
          const filesPayload = args.paths.map((p) => ({ fileName: path.basename(p), filePath: p }));
          const res = await svc.fileManager.uploadFilesWithProgress(conn, {
            files: filesPayload,
            targetDir: args.targetDir,
            taskId,
            adbManager: svc.adbManager,
            adbSerial,
            onProgress: (p) => svc.upsertTransferProgress({ ...p, slot: args.slot, deviceName: devName }),
          });
          svc.broadcastFmChanged(args.slot, 'drop-send', { targetDir: res.targetDir || args.targetDir, fileNames: filesPayload.map((f) => f.fileName) });
          return { sent: true, taskId, ...res };
        },
      },
      {
        name: 'album_upload',
        safety: 'action',
        description: `上传电脑图片/视频到手机相册（默认官方目录 ${OFFICIAL_UPLOAD_DIR}）。仅允许图片和视频扩展名，需用户确认后执行。`,
        parameters: {
          type: 'object',
          properties: {
            slot: { type: 'string', description: '目标设备槽位，默认 phone' },
            paths: { type: 'array', items: { type: 'string' }, description: '本地图片/视频文件路径列表' },
            targetDir: { type: 'string', description: `手机目标目录，默认 ${OFFICIAL_UPLOAD_DIR}` },
          },
          required: ['paths'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止执行相册上传');
          const { slot } = svc._requireConnectedPhone(args.slot || 'phone');
          const rawPaths = Array.isArray(args.paths) ? args.paths : [];
          if (!rawPaths.length) throw new Error('请指定至少一个图片或视频文件');
          const resolvedPaths = [];
          let totalBytes = 0;
          for (const p of rawPaths) {
            const rp = svc.resolveAllowedPcPath(p, { mustExist: true });
            const ext = path.extname(rp).toLowerCase();
            if (!MEDIA_EXTENSIONS.has(ext)) {
              throw new Error(`相册上传仅支持图片/视频文件，不支持：${path.basename(rp)}`);
            }
            const st = await fs.promises.stat(rp);
            if (!st.isFile()) throw new Error(`路径不是文件：${rp}`);
            totalBytes += st.size;
            resolvedPaths.push(rp);
          }
          const targetDir = String(args.targetDir || OFFICIAL_UPLOAD_DIR).trim() || OFFICIAL_UPLOAD_DIR;
          return {
            title: '上传图片/视频到手机相册',
            summary: `将上传 ${resolvedPaths.length} 个媒体文件（共 ${formatByteSize(totalBytes)}）到 ${targetDir}`,
            risk: 'medium',
            details: [
              { label: '目标设备', value: slot },
              { label: '目标目录', value: targetDir },
              { label: '总大小', value: formatByteSize(totalBytes) },
              ...resolvedPaths.map((p, i) => ({ label: `媒体 ${i + 1}`, value: p })),
            ],
            normalizedArgs: { slot, paths: resolvedPaths, targetDir },
          };
        },
        async execute(args) {
          const { conn, adbSerial } = svc._requireConnectedPhone(args.slot);
          const taskId = crypto.randomUUID().replace(/-/g, '');
          const devName = (conn.deviceInfo && conn.deviceInfo.mobileDeviceName) || args.slot;
          const filesPayload = args.paths.map((p) => ({ fileName: path.basename(p), filePath: p }));
          const res = await svc.fileManager.uploadFilesWithProgress(conn, {
            files: filesPayload,
            targetDir: args.targetDir,
            taskId,
            adbManager: svc.adbManager,
            adbSerial,
            onProgress: (p) => svc.upsertTransferProgress({ ...p, slot: args.slot, deviceName: devName }),
          });
          svc.broadcastFmChanged(args.slot, 'drop-send', { targetDir: res.targetDir || args.targetDir, fileNames: filesPayload.map((f) => f.fileName) });
          return { uploaded: true, targetDir: res.targetDir || args.targetDir, taskId, ...res };
        },
      },
      {
        name: 'save_phone_file_to_pc',
        safety: 'action',
        description: '将手机或平板上的文件保存到电脑接收目录。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: {
            slot: { type: 'string', description: '来源设备槽位，默认 phone' },
            paths: { type: 'array', items: { type: 'string' }, description: '手机上的文件路径列表' },
          },
          required: ['paths'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止执行跨端文件传输');
          const { slot } = svc._requireConnectedPhone(args.slot || 'phone');
          const pathsList = (Array.isArray(args.paths) ? args.paths : []).map((p) => String(p || '').trim()).filter(Boolean);
          if (!pathsList.length) throw new Error('手机文件路径列表不能为空');
          const recvDir = typeof svc.getReceiveDir === 'function' ? svc.getReceiveDir() : '';
          return {
            title: '保存手机文件到电脑',
            summary: `将从设备（${slot}）下载 ${pathsList.length} 个文件到电脑接收目录`,
            risk: 'medium',
            details: [
              { label: '来源设备', value: slot },
              { label: '电脑接收目录', value: recvDir || '默认接收目录' },
              ...pathsList.map((p, i) => ({ label: `文件 ${i + 1}`, value: p })),
            ],
            normalizedArgs: { slot, paths: pathsList },
          };
        },
        async execute(args) {
          const { conn, adbSerial } = svc._requireConnectedPhone(args.slot);
          const recvDir = typeof svc.getReceiveDir === 'function' ? svc.getReceiveDir() : '';
          const saved = await svc.fileManager.saveFilesToDirectory(conn, args.paths, recvDir, {
            adbManager: svc.adbManager,
            adbSerial,
          });
          return { saved: true, targetDir: recvDir, files: saved };
        },
      },
      {
        name: 'create_note',
        safety: 'action',
        description: '新建原子笔记并同步到云端（请使用 Markdown 编写内容）。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '笔记标题' },
            markdown: { type: 'string', description: '笔记正文（Markdown）' },
            noteBookGuid: { type: 'string', description: '可选笔记本 guid，默认 0（未分类）' },
          },
          required: ['title', 'markdown'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止新建真实云端笔记');
          const title = String(args.title || '').trim();
          const markdown = String(args.markdown || '').trim();
          if (!title) throw new Error('笔记标题不能为空');
          return {
            title: '新建原子笔记',
            summary: `将新建笔记「${title}」并同步到云端`,
            risk: 'medium',
            details: [
              { label: '标题', value: title },
              { label: '笔记本', value: String(args.noteBookGuid || '未分类') },
              { label: '内容预览', value: markdown.slice(0, 300) },
            ],
            normalizedArgs: { title, markdown, noteBookGuid: String(args.noteBookGuid || '0') },
          };
        },
        async execute(args) {
          if (!svc.notesManager) throw new Error('笔记服务不可用');
          const html = svc.markdownToVnoteHtml(args.markdown);
          const saved = await svc.notesManager.saveNote({
            title: args.title,
            content: html,
            noteBookGuid: args.noteBookGuid || '0',
          });
          svc.broadcastSse('notes-updated', { action: 'save', guid: saved.guid || '' });
          return { created: true, guid: saved.guid || '', title: args.title };
        },
      },
      {
        name: 'edit_note',
        safety: 'action',
        description: '编辑已有原子笔记（支持 append 追加或 replace 替换纯文本笔记；禁止修改手写/加锁笔记，含附件笔记仅允许 append）。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: {
            guid: { type: 'string', description: '要编辑的笔记 guid' },
            mode: { type: 'string', enum: ['append', 'replace'], description: 'append 追加（推荐）或 replace 全文替换' },
            title: { type: 'string', description: '可选新标题' },
            markdown: { type: 'string', description: '追加或替换的 Markdown 内容' },
          },
          required: ['guid', 'mode', 'markdown'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止编辑真实云端笔记');
          if (!svc.notesManager) throw new Error('笔记服务不可用');
          const guid = String(args.guid || '').trim();
          const mode = args.mode === 'replace' ? 'replace' : 'append';
          const note = await svc.notesManager.getNoteDetail(guid);
          if (!note) throw new Error(`未找到笔记：${guid}`);
          if (note.isHandwrite || Number(note.type) === 100) {
            throw new Error('禁止修改手写笔记，避免损坏原始笔迹');
          }
          if (note.isLocked || Number(note.encryptType) === 1) {
            throw new Error('禁止修改已加锁的隐私笔记');
          }
          const rawHtml = String(note.content || note.text || '');
          const hasAttachments = noteHasAttachments(note, rawHtml);
          if (mode === 'replace' && hasAttachments) {
            throw new Error('该笔记包含图片或附件，禁止整篇替换（以免丢失附件）；请改用 append 追加模式');
          }
          const nextTitle = args.title ? String(args.title).trim() : (note.title || '');
          const markdown = String(args.markdown || '').trim();
          if (!markdown) throw new Error('修改内容不能为空');
          return {
            title: mode === 'replace' ? '⚠️ 全文替换原子笔记' : '追加内容到原子笔记',
            summary: mode === 'replace'
              ? `将使用新内容替换笔记「${note.title || guid}」的全文`
              : `将在笔记「${note.title || guid}」末尾追加内容（保留原内容与附件）`,
            risk: mode === 'replace' ? 'high' : 'medium',
            details: [
              { label: '笔记标题', value: nextTitle || '无标题笔记' },
              { label: '编辑模式', value: mode === 'replace' ? '全文替换' : '末尾追加' },
              { label: '内容预览', value: markdown.slice(0, 350) },
            ],
            normalizedArgs: { guid, mode, title: nextTitle, markdown, noteBookGuid: String(note.noteBookGuid || '0') },
          };
        },
        async execute(args) {
          if (!svc.notesManager) throw new Error('笔记服务不可用');
          const latest = await svc.notesManager.getNoteDetail(args.guid);
          if (latest.isHandwrite || Number(latest.type) === 100) throw new Error('禁止修改手写笔记');
          if (latest.isLocked || Number(latest.encryptType) === 1) throw new Error('禁止修改已加锁笔记');
          const addHtml = svc.markdownToVnoteHtml(args.markdown);
          let nextHtml = addHtml;
          if (args.mode === 'append') {
            const oldHtml = String(latest.content || latest.text || '');
            nextHtml = oldHtml ? `${oldHtml}\n${addHtml}` : addHtml;
          } else if (noteHasAttachments(latest)) {
            throw new Error('该笔记包含附件，已拦截全文替换');
          }
          const saved = await svc.notesManager.saveNote({
            guid: args.guid,
            title: args.title || latest.title || '',
            content: nextHtml,
            noteBookGuid: args.noteBookGuid || String(latest.noteBookGuid || '0'),
          });
          svc.broadcastSse('notes-updated', { action: 'save', guid: saved.guid || args.guid });
          return { updated: true, guid: saved.guid || args.guid, mode: args.mode };
        },
      },
      {
        name: 'delete_note',
        safety: 'action',
        description: '删除指定 guid 的原子笔记（高危操作，需用户明确确认）。',
        parameters: {
          type: 'object',
          properties: {
            guids: { type: 'array', items: { type: 'string' }, description: '要删除的笔记 guid 列表' },
          },
          required: ['guids'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止删除真实云端笔记');
          if (!svc.notesManager) throw new Error('笔记服务不可用');
          const guids = (Array.isArray(args.guids) ? args.guids : []).map((g) => String(g || '').trim()).filter(Boolean);
          if (!guids.length) throw new Error('笔记 guid 列表不能为空');
          const list = Array.isArray(svc.notesManager.notes) ? svc.notesManager.notes : [];
          const details = guids.map((g, idx) => {
            const hit = list.find((n) => String(n.guid) === g);
            return { label: `笔记 ${idx + 1}`, value: hit ? `${hit.titleText || hit.title || '无标题'} (${g})` : g };
          });
          return {
            title: '⚠️ 删除原子笔记',
            summary: `将删除 ${guids.length} 篇云端笔记`,
            risk: 'high',
            details,
            normalizedArgs: { guids },
          };
        },
        async execute(args) {
          if (!svc.notesManager) throw new Error('笔记服务不可用');
          const result = await svc.notesManager.deleteNotes(args.guids);
          svc.broadcastSse('notes-updated', { action: 'delete', guid: String(args.guids[0] || '') });
          return { deleted: true, guids: args.guids, result };
        },
      },
      {
        name: 'save_calendar_event',
        safety: 'action',
        description: '新建或修改日历日程并同步到云端。需用户确认后执行。',
        parameters: {
          type: 'object',
          properties: {
            guid: { type: 'string', description: '编辑现有日程时传入 guid，新建时省略' },
            title: { type: 'string', description: '日程标题' },
            startTime: { type: 'string', description: '开始时间（ISO 8601 或本地时间字符串或毫秒时间戳）' },
            endTime: { type: 'string', description: '结束时间（ISO 8601 或本地时间字符串或毫秒时间戳）' },
            allDay: { type: 'boolean', description: '是否全天事件' },
            location: { type: 'string', description: '可选地点' },
            description: { type: 'string', description: '可选备注' },
            rule: { type: 'string', description: '可选重复规则，如 FREQ=DAILY / FREQ=WEEKLY' },
            calendarId: { type: 'string', description: '可选所属日历 ID' },
          },
          required: ['title', 'startTime'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止创建或修改真实日程');
          const title = String(args.title || '').trim();
          if (!title) throw new Error('日程标题不能为空');
          const dtStart = parseDateTimeInput(args.startTime);
          if (!Number.isFinite(dtStart)) throw new Error(`无法解析开始时间：${args.startTime}`);
          const rawEnd = args.endTime !== undefined ? parseDateTimeInput(args.endTime) : dtStart + 3600000;
          const dtEnd = Number.isFinite(rawEnd) && rawEnd >= dtStart ? rawEnd : dtStart + 3600000;
          const isEdit = Boolean(args.guid);
          return {
            title: isEdit ? '修改日历日程' : '新建日历日程',
            summary: `${isEdit ? '将修改' : '将创建'}日程「${title}」`,
            risk: 'medium',
            details: [
              { label: '标题', value: title },
              { label: '开始时间', value: formatDateTimeLocal(dtStart) },
              { label: '结束时间', value: formatDateTimeLocal(dtEnd) },
              ...(args.location ? [{ label: '地点', value: String(args.location) }] : []),
              ...(args.rule ? [{ label: '重复规则', value: String(args.rule) }] : []),
            ],
            normalizedArgs: {
              guid: args.guid ? String(args.guid).trim() : undefined,
              calendarId: args.calendarId ? String(args.calendarId).trim() : undefined,
              title,
              dtStart,
              dtEnd,
              allDay: Boolean(args.allDay),
              location: String(args.location || '').trim(),
              description: String(args.description || '').trim(),
              rule: String(args.rule || '').trim(),
            },
          };
        },
        async execute(args) {
          if (!svc.calendarManager) throw new Error('日历服务不可用');
          const result = await svc.calendarManager.saveEvent(args);
          svc.broadcastSse('calendar-updated', { action: 'save', guid: String(args.guid || (result && result.guid) || '') });
          return { saved: true, title: args.title, result };
        },
      },
      {
        name: 'delete_calendar_event',
        safety: 'action',
        description: '删除指定 guid 的日历日程（高危操作，需用户明确确认）。',
        parameters: {
          type: 'object',
          properties: {
            guid: { type: 'string', description: '要删除的日程 guid' },
          },
          required: ['guid'],
        },
        async prepare(args) {
          if (svc.isDemoMode()) throw new Error('演示模式下禁止删除真实日程');
          if (!svc.calendarManager) throw new Error('日历服务不可用');
          const guid = String(args.guid || '').trim();
          if (!guid) throw new Error('日程 guid 不能为空');
          const events = Array.isArray(svc.calendarManager.events) ? svc.calendarManager.events : [];
          const hit = events.find((e) => String(e.guid || e.id) === guid);
          return {
            title: '⚠️ 删除日历日程',
            summary: hit ? `将永久删除日程「${hit.title || guid}」` : `将永久删除日程 (${guid})`,
            risk: 'high',
            details: [
              { label: '日程 ID', value: guid },
              ...(hit ? [
                { label: '标题', value: hit.title || '(无标题)' },
                { label: '时间', value: `${formatDateTimeLocal(hit.dtStart || hit.startTime)} ~ ${formatDateTimeLocal(hit.dtEnd || hit.dtStart || hit.startTime)}` },
              ] : []),
            ],
            normalizedArgs: { guid },
          };
        },
        async execute(args) {
          if (!svc.calendarManager) throw new Error('日历服务不可用');
          const result = await svc.calendarManager.deleteEvent(args.guid);
          svc.broadcastSse('calendar-updated', { action: 'delete', guid: args.guid });
          return { deleted: true, guid: args.guid, result };
        },
      },
    ];
  }

  _getToolSchemas() {
    return this.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  _findTool(name) {
    return this.tools.find((t) => t.name === name) || null;
  }

  _sanitizeMessagesForHistory(messages, { dropPendingTail = true } = {}) {
    const list = Array.isArray(messages) ? messages.filter((m) => m && typeof m === 'object' && m.role) : [];
    let sliced = list.slice(-MAX_SESSION_MESSAGES);
    // Drop leading orphan tool messages
    while (sliced.length > 0 && sliced[0].role === 'tool') {
      sliced = sliced.slice(1);
    }
    if (dropPendingTail) {
      // Drop trailing assistant tool_calls that do not have matching tool responses
      while (sliced.length > 0) {
        const last = sliced[sliced.length - 1];
        if (last.role === 'assistant' && Array.isArray(last.tool_calls) && last.tool_calls.length > 0) {
          sliced = sliced.slice(0, -1);
          continue;
        }
        // Also drop incomplete trailing tool response block if its preceding assistant tool_calls has unmatched ids
        if (last.role === 'tool') {
          let idx = sliced.length - 1;
          const seenToolIds = new Set();
          while (idx >= 0 && sliced[idx].role === 'tool') {
            if (sliced[idx].tool_call_id) seenToolIds.add(String(sliced[idx].tool_call_id));
            idx -= 1;
          }
          const owner = idx >= 0 ? sliced[idx] : null;
          if (!owner || owner.role !== 'assistant' || !Array.isArray(owner.tool_calls)) {
            sliced = sliced.slice(0, idx + 1);
            continue;
          }
          const expectedIds = owner.tool_calls.map((tc) => String((tc && tc.id) || '')).filter(Boolean);
          const allMatched = expectedIds.every((id) => seenToolIds.has(id));
          if (!allMatched) {
            sliced = sliced.slice(0, idx);
            continue;
          }
        }
        break;
      }
    }
    return sliced;
  }

  _deriveSessionTitle(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return DEFAULT_SESSION_TITLE;
    return clean.length > 24 ? `${clean.slice(0, 24)}…` : clean;
  }

  _loadSessions() {
    if (!this.sessionsPath) return;
    try {
      if (!fs.existsSync(this.sessionsPath)) return;
      const raw = JSON.parse(fs.readFileSync(this.sessionsPath, 'utf8'));
      if (!raw || typeof raw !== 'object') return;
      const now = Date.now();
      const loadedActions = Array.isArray(raw.actions) ? raw.actions : [];
      for (const a of loadedActions) {
        if (!a || !a.actionId || !a.sessionId) continue;
        const status = (a.status === 'pending' || a.status === 'processing') ? 'expired' : (a.status || 'expired');
        const error = (a.status === 'pending' || a.status === 'processing')
          ? '应用重启后待确认操作已自动失效'
          : String(a.error || '');
        this.pendingActions.set(String(a.actionId), {
          actionId: String(a.actionId),
          sessionId: String(a.sessionId),
          toolCallId: String(a.toolCallId || ''),
          toolName: String(a.toolName || ''),
          args: a.args && typeof a.args === 'object' ? a.args : {},
          title: String(a.title || a.toolName || ''),
          summary: String(a.summary || ''),
          details: Array.isArray(a.details) ? a.details : [],
          risk: a.risk || 'medium',
          status,
          result: a.result || null,
          error,
          createdAt: Number(a.createdAt) || now,
          expiresAt: Number(a.expiresAt) || now,
        });
      }
      const loadedSessions = Array.isArray(raw.sessions) ? raw.sessions : [];
      for (const s of loadedSessions.slice(0, MAX_PERSISTED_SESSIONS)) {
        if (!s || !s.id) continue;
        const sid = String(s.id).trim();
        if (!sid) continue;
        const createdAt = Number(s.createdAt) || Number(s.updatedAt) || now;
        const updatedAt = Number(s.updatedAt) || createdAt;
        this.sessions.set(sid, {
          id: sid,
          title: String(s.title || '').trim() || DEFAULT_SESSION_TITLE,
          messages: this._sanitizeMessagesForHistory(s.messages, { dropPendingTail: true }),
          displayItems: Array.isArray(s.displayItems) ? s.displayItems.slice(-MAX_DISPLAY_ITEMS) : [],
          activeTurnActionIds: [],
          createdAt,
          updatedAt,
        });
      }
    } catch (_) {
      // Ignore corrupt session store so startup stays healthy
    }
  }

  _saveSessions() {
    if (!this.sessionsPath) return;
    try {
      const sorted = Array.from(this.sessions.values())
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, MAX_PERSISTED_SESSIONS);
      const keepIds = new Set(sorted.map((s) => s.id));
      const sessions = sorted.map((s) => ({
        id: s.id,
        title: s.title || DEFAULT_SESSION_TITLE,
        messages: this._sanitizeMessagesForHistory(s.messages, { dropPendingTail: true }),
        displayItems: Array.isArray(s.displayItems) ? s.displayItems.slice(-MAX_DISPLAY_ITEMS) : [],
        createdAt: s.createdAt || s.updatedAt || Date.now(),
        updatedAt: s.updatedAt || Date.now(),
      }));
      const actions = Array.from(this.pendingActions.values())
        .filter((a) => keepIds.has(a.sessionId))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, MAX_PERSISTED_ACTIONS)
        .map((a) => ({
          ...this._serializeAction(a),
          toolCallId: a.toolCallId || '',
        }));
      const dir = path.dirname(this.sessionsPath);
      fs.mkdirSync(dir, { recursive: true });
      const payload = JSON.stringify({ version: 1, sessions, actions }, null, 2);
      const tmpPath = `${this.sessionsPath}.tmp`;
      try {
        fs.writeFileSync(tmpPath, payload, 'utf8');
        fs.renameSync(tmpPath, this.sessionsPath);
      } catch (_) {
        try { fs.unlinkSync(tmpPath); } catch (__) {}
        fs.writeFileSync(this.sessionsPath, payload, 'utf8');
      }
    } catch (_) {
      // Disk persistence errors must never break an active chat turn
    }
  }

  _getOrCreateSession(sessionId = '') {
    const sid = String(sessionId || '').trim() || 'default';
    if (!this.sessions.has(sid)) {
      const now = Date.now();
      this.sessions.set(sid, {
        id: sid,
        title: DEFAULT_SESSION_TITLE,
        messages: [], // internal LLM message list (without system prompt)
        displayItems: [], // structured UI transcript
        activeTurnActionIds: [],
        createdAt: now,
        updatedAt: now,
      });
    }
    return this.sessions.get(sid);
  }

  _buildSessionSummary(sess) {
    const items = Array.isArray(sess.displayItems) ? sess.displayItems : [];
    const lastTextItem = [...items].reverse().find((it) => it && (it.role === 'assistant' || it.role === 'user') && it.content);
    const preview = lastTextItem ? String(lastTextItem.content).replace(/\s+/g, ' ').trim().slice(0, 42) : '';
    let pendingCount = 0;
    for (const a of this.pendingActions.values()) {
      if (a.sessionId === sess.id && a.status === 'pending') pendingCount += 1;
    }
    return {
      id: sess.id,
      title: sess.title || DEFAULT_SESSION_TITLE,
      createdAt: sess.createdAt || sess.updatedAt || Date.now(),
      updatedAt: sess.updatedAt || Date.now(),
      messageCount: items.length,
      lastPreview: preview,
      pendingCount,
      busy: this.isSessionRunning(sess.id),
    };
  }

  listSessions() {
    this._pruneExpiredActions();
    return Array.from(this.sessions.values())
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map((s) => this._buildSessionSummary(s));
  }

  createSession({ title = '' } = {}) {
    const id = `s-${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    this.sessions.set(id, {
      id,
      title: String(title || '').trim().slice(0, 60) || DEFAULT_SESSION_TITLE,
      messages: [],
      displayItems: [],
      activeTurnActionIds: [],
      createdAt: now,
      updatedAt: now,
    });
    this._saveSessions();
    return this.getSessionState(id);
  }

  renameSession(sessionId, title) {
    const sid = String(sessionId || '').trim();
    const nextTitle = String(title || '').trim().slice(0, 60);
    if (!sid || !this.sessions.has(sid)) {
      const err = new Error('未找到对应的会话');
      err.statusCode = 404;
      throw err;
    }
    if (!nextTitle) {
      const err = new Error('会话标题不能为空');
      err.statusCode = 400;
      throw err;
    }
    const sess = this.sessions.get(sid);
    sess.title = nextTitle;
    sess.updatedAt = Date.now();
    this._saveSessions();
    return this._buildSessionSummary(sess);
  }

  deleteSession(sessionId) {
    const sid = String(sessionId || '').trim();
    if (!sid) {
      const err = new Error('会话 ID 不能为空');
      err.statusCode = 400;
      throw err;
    }
    this.abortSession(sid);
    for (const [id, act] of this.pendingActions.entries()) {
      if (act.sessionId === sid) this.pendingActions.delete(id);
    }
    const deleted = this.sessions.delete(sid);
    this._saveSessions();
    return { deleted, sessionId: sid, sessions: this.listSessions() };
  }

  clearAllSessions() {
    const clearedCount = this.sessions.size;
    for (const sid of Array.from(this.activeControllers.keys())) {
      this.abortSession(sid);
    }
    this.pendingActions.clear();
    this.sessions.clear();
    this._saveSessions();
    const fresh = this.createSession({});
    return {
      clearedCount,
      ...fresh,
    };
  }

  isSessionRunning(sessionId = 'default') {
    const sid = String(sessionId || '').trim() || 'default';
    return this.activeControllers.has(sid);
  }

  abortSession(sessionId = 'default') {
    const sid = String(sessionId || '').trim() || 'default';
    const entry = this.activeControllers.get(sid);
    if (!entry) return { ok: true, aborted: false, sessionId: sid };
    entry.aborted = true;
    try {
      entry.controller.abort(new Error('USER_ABORTED'));
    } catch (_) {}
    return { ok: true, aborted: true, sessionId: sid };
  }

  _isAbortError(err, signal = null) {
    if (signal && signal.aborted) return true;
    if (!err) return false;
    return err.name === 'AbortError' || err.message === 'USER_ABORTED' || err.message === 'CLIENT_DISCONNECTED' || err.code === 'ABORT_ERR';
  }

  _registerRun(sessionId = 'default', externalSignal = null) {
    const sid = String(sessionId || '').trim() || 'default';
    if (this.activeControllers.has(sid)) {
      const err = new Error('当前会话正在生成中，请先停止或等待完成');
      err.statusCode = 409;
      throw err;
    }
    const controller = new AbortController();
    const entry = { controller, aborted: false };
    this.activeControllers.set(sid, entry);
    const onExtAbort = () => {
      entry.aborted = true;
      try {
        controller.abort((externalSignal && externalSignal.reason) || new Error('CLIENT_DISCONNECTED'));
      } catch (_) {}
    };
    if (externalSignal) {
      if (externalSignal.aborted) onExtAbort();
      else if (typeof externalSignal.addEventListener === 'function') {
        externalSignal.addEventListener('abort', onExtAbort, { once: true });
      }
    }
    const cleanup = () => {
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onExtAbort);
      }
      if (this.activeControllers.get(sid) === entry) {
        this.activeControllers.delete(sid);
      }
    };
    return { signal: controller.signal, entry, cleanup };
  }

  _pruneExpiredActions() {
    const now = Date.now();
    for (const [id, act] of this.pendingActions.entries()) {
      if (act.status === 'pending' && now > act.expiresAt) {
        act.status = 'expired';
      }
    }
  }

  _serializeAction(act) {
    return {
      actionId: act.actionId,
      sessionId: act.sessionId,
      toolName: act.toolName,
      title: act.title,
      summary: act.summary,
      details: act.details,
      risk: act.risk,
      status: act.status,
      result: act.result || null,
      error: act.error || '',
      createdAt: act.createdAt,
      expiresAt: act.expiresAt,
    };
  }

  getSessionState(sessionId = 'default') {
    this._pruneExpiredActions();
    const sess = this._getOrCreateSession(sessionId);
    const sessionActions = Array.from(this.pendingActions.values())
      .filter((a) => a.sessionId === sess.id)
      .map((a) => this._serializeAction(a));
    const pending = sessionActions.filter((a) => a.status === 'pending');
    return {
      sessionId: sess.id,
      title: sess.title || DEFAULT_SESSION_TITLE,
      createdAt: sess.createdAt || sess.updatedAt || Date.now(),
      updatedAt: sess.updatedAt || Date.now(),
      busy: this.isSessionRunning(sess.id),
      displayItems: sess.displayItems,
      pendingActions: pending,
      actions: sessionActions,
      sessions: this.listSessions(),
      config: this.getPublicConfig(),
    };
  }

  clearSession(sessionId = 'default') {
    const sid = String(sessionId || '').trim() || 'default';
    this.abortSession(sid);
    for (const [id, act] of this.pendingActions.entries()) {
      if (act.sessionId === sid && act.status === 'pending') {
        act.status = 'rejected';
        act.error = '对话已清空';
      }
    }
    const sess = this._getOrCreateSession(sid);
    sess.messages = [];
    sess.displayItems = [];
    sess.activeTurnActionIds = [];
    sess.title = DEFAULT_SESSION_TITLE;
    sess.updatedAt = Date.now();
    this._saveSessions();
    return this.getSessionState(sid);
  }

  async _callLlm(messages, { overrideConfig = null, useTools = true, stream = false, signal = null, onDelta = null } = {}) {
    const savedCfg = this.configStore.getRaw();
    const cfg = overrideConfig ? { ...savedCfg, ...overrideConfig } : savedCfg;
    if (overrideConfig && overrideConfig.baseUrl !== undefined) {
      const overrideKey = overrideConfig.apiKey !== undefined ? String(overrideConfig.apiKey || '').trim() : '';
      const savedOrigin = getUrlOriginSafe(savedCfg.baseUrl);
      const overrideOrigin = getUrlOriginSafe(overrideConfig.baseUrl);
      if (!overrideKey && overrideOrigin !== savedOrigin) {
        cfg.apiKey = '';
      }
    }
    const url = normalizeChatCompletionsUrl(cfg.baseUrl);
    if (!url) throw new Error('尚未配置 AI API Base URL，请先点击右上角「API 设置」填写');
    validateLlmBaseUrl(url);
    if (!cfg.model) throw new Error('尚未配置 AI 模型名称，请先在「API 设置」中填写');
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const payload = {
      model: cfg.model,
      temperature: clampNumber(cfg.temperature, 0, 1.5, 0.4),
      messages,
      ...(stream ? { stream: true } : {}),
    };
    if (useTools) {
      payload.tools = this._getToolSchemas();
      payload.tool_choice = 'auto';
    }
    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    });
    if (!resp.ok) {
      const text = await resp.text();
      const data = safeJsonParse(text, null);
      const errMsg = (data && data.error && (data.error.message || data.error)) || text.slice(0, 240) || `HTTP ${resp.status}`;
      throw new Error(`AI API 请求失败 (${resp.status}): ${errMsg}`);
    }

    const ct = resp.headers && typeof resp.headers.get === 'function'
      ? String(resp.headers.get('content-type') || '').toLowerCase()
      : '';
    const canStream = Boolean(stream && resp.body && !ct.includes('application/json'));

    if (!canStream) {
      const text = await resp.text();
      const data = safeJsonParse(text, null);
      const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
      if (!choice || !choice.message) {
        throw new Error('AI API 返回格式异常（缺少 choices[0].message）');
      }
      const msg = choice.message;
      if (typeof onDelta === 'function') {
        const reasoning = String(msg.reasoning_content || msg.reasoning || '');
        if (reasoning) onDelta({ type: 'reasoning', delta: reasoning, fullReasoning: reasoning });
        if (msg.content) onDelta({ type: 'text', delta: String(msg.content), fullText: String(msg.content) });
      }
      return msg;
    }

    let content = '';
    let reasoning = '';
    const toolCallsMap = new Map();
    let buffer = '';
    let streamDone = false;
    const decoder = new TextDecoder('utf-8');

    const processLine = (rawLine) => {
      const line = String(rawLine || '').trim();
      if (!line || !line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr) return;
      if (dataStr === '[DONE]') {
        streamDone = true;
        return;
      }
      const chunk = safeJsonParse(dataStr, null);
      if (!chunk) return;
      if (chunk.error && chunk.error.message) {
        throw new Error(`AI 流式返回错误: ${chunk.error.message}`);
      }
      const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
      if (!choice) return;
      const delta = choice.delta || choice.message || null;
      if (!delta || typeof delta !== 'object') return;
      const rPiece = delta.reasoning_content ?? delta.reasoning;
      if (typeof rPiece === 'string' && rPiece) {
        reasoning += rPiece;
        if (typeof onDelta === 'function') onDelta({ type: 'reasoning', delta: rPiece, fullReasoning: reasoning });
      }
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        if (typeof onDelta === 'function') onDelta({ type: 'text', delta: delta.content, fullText: content });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          if (!tc || typeof tc !== 'object') continue;
          const idx = typeof tc.index === 'number' ? tc.index : toolCallsMap.size;
          if (!toolCallsMap.has(idx)) {
            toolCallsMap.set(idx, { id: '', type: 'function', function: { name: '', arguments: '' } });
          }
          const acc = toolCallsMap.get(idx);
          if (tc.id) acc.id = String(tc.id);
          if (tc.type) acc.type = String(tc.type);
          if (tc.function && typeof tc.function === 'object') {
            if (typeof tc.function.name === 'string' && tc.function.name) {
              acc.function.name += tc.function.name;
            }
            if (typeof tc.function.arguments === 'string' && tc.function.arguments) {
              acc.function.arguments += tc.function.arguments;
            }
          }
        }
      }
    };

    const consumeText = (chunkText) => {
      if (!chunkText) return;
      buffer += chunkText;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const ln of lines) {
        processLine(ln);
        if (streamDone) break;
      }
    };

    if (typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      try {
        while (!streamDone) {
          if (signal && signal.aborted) {
            reader.cancel().catch(() => {});
            break;
          }
          const { value, done } = await reader.read();
          if (done) break;
          if (value) consumeText(decoder.decode(value, { stream: true }));
        }
      } catch (err) {
        reader.cancel().catch(() => {});
        if (!this._isAbortError(err, signal)) throw err;
      }
    } else if (resp.body[Symbol.asyncIterator]) {
      try {
        for await (const chunk of resp.body) {
          if (signal && signal.aborted) break;
          if (chunk) {
            const buf = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
            consumeText(buf);
          }
          if (streamDone) break;
        }
      } catch (err) {
        if (!this._isAbortError(err, signal)) throw err;
      }
    }
    const tail = decoder.decode();
    if (tail) consumeText(tail);
    if (!streamDone && buffer.trim()) processLine(buffer);

    const toolCalls = Array.from(toolCallsMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, tc]) => ({
        id: tc.id || crypto.randomUUID(),
        type: tc.type || 'function',
        function: tc.function,
      }))
      .filter((tc) => tc.function && tc.function.name);

    return {
      role: 'assistant',
      content,
      ...(reasoning ? { reasoning_content: reasoning } : {}),
      ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      aborted: Boolean(signal && signal.aborted),
    };
  }

  async testConnection(overrideConfig = null) {
    const msg = await this._callLlm(
      [{ role: 'user', content: '请只回复 OK' }],
      { overrideConfig, useTools: false }
    );
    return { ok: true, reply: String(msg.content || '').trim() || 'OK' };
  }

  async _runToolLoop(sess, { stream = false, signal = null, onEvent = null } = {}) {
    const maxSteps = this.configStore.getRaw().maxToolSteps || 6;
    const readLogs = [];
    const newPendingActions = [];
    const emit = (type, data) => {
      if (typeof onEvent !== 'function') return;
      try { onEvent(type, data); } catch (_) {}
    };

    const finalizeAborted = (partialText = '', partialReasoning = '', stepStartMsgLen = sess.messages.length, { alreadyDisplayedText = false, abortedActions = [] } = {}) => {
      if (Array.isArray(abortedActions) && abortedActions.length > 0) {
        for (const act of abortedActions) {
          if (act && act.status === 'pending') {
            act.status = 'rejected';
            act.error = '生成已中断';
          }
        }
        sess.activeTurnActionIds = [];
      }
      sess.messages.length = Math.min(sess.messages.length, stepStartMsgLen);
      const cleanPartial = String(partialText || '');
      if (cleanPartial.trim()) {
        sess.messages.push({ role: 'assistant', content: cleanPartial });
        if (!alreadyDisplayedText) {
          sess.displayItems.push({
            id: crypto.randomUUID(),
            role: 'assistant',
            content: `${cleanPartial}\n\n*（已中断生成）*`,
            ...(partialReasoning ? { reasoning: partialReasoning } : {}),
            aborted: true,
            time: Date.now(),
          });
        }
      } else {
        sess.displayItems.push({
          id: crypto.randomUUID(),
          role: 'tool-log',
          toolName: 'abort',
          ok: true,
          summary: '已中断本次生成',
          time: Date.now(),
        });
      }
      sess.updatedAt = Date.now();
      this._saveSessions();
      emit('aborted', { sessionId: sess.id, partialText: cleanPartial, displayItems: sess.displayItems });
      return {
        sessionId: sess.id,
        reply: cleanPartial,
        aborted: true,
        readLogs,
        pendingActions: newPendingActions.filter((a) => a.status === 'pending').map((a) => this._serializeAction(a)),
        displayItems: sess.displayItems,
      };
    };

    for (let step = 0; step < maxSteps; step += 1) {
      const stepStartMsgLen = sess.messages.length;
      if (signal && signal.aborted) {
        return finalizeAborted('', '', stepStartMsgLen);
      }
      emit('status', { step: step + 1, message: step === 0 ? '正在思考...' : '正在整合查询结果...' });

      const llmMessages = [
        { role: 'system', content: this._buildSystemPrompt() },
        ...this._sanitizeMessagesForHistory(sess.messages, { dropPendingTail: false }),
      ];
      let stepText = '';
      let stepReasoning = '';
      let assistantMsg;
      try {
        assistantMsg = await this._callLlm(llmMessages, {
          useTools: true,
          stream,
          signal,
          onDelta: (d) => {
            if (d.type === 'text') {
              stepText = d.fullText;
              emit('text', d);
            } else if (d.type === 'reasoning') {
              stepReasoning = d.fullReasoning;
              emit('reasoning', d);
            }
          },
        });
      } catch (err) {
        if (this._isAbortError(err, signal)) {
          return finalizeAborted(stepText, stepReasoning, stepStartMsgLen);
        }
        throw err;
      }

      if (assistantMsg.aborted || (signal && signal.aborted)) {
        return finalizeAborted(stepText || assistantMsg.content || '', stepReasoning || assistantMsg.reasoning_content || '', stepStartMsgLen);
      }

      const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : [];
      const finalReasoning = String(assistantMsg.reasoning_content || stepReasoning || '');

      sess.messages.push({
        role: 'assistant',
        content: assistantMsg.content || '',
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      });

      if (!toolCalls.length) {
        if (assistantMsg.content) {
          sess.displayItems.push({
            id: crypto.randomUUID(),
            role: 'assistant',
            content: String(assistantMsg.content),
            ...(finalReasoning ? { reasoning: finalReasoning } : {}),
            time: Date.now(),
          });
        }
        sess.updatedAt = Date.now();
        this._saveSessions();
        return {
          sessionId: sess.id,
          reply: String(assistantMsg.content || ''),
          readLogs,
          pendingActions: newPendingActions.map((a) => this._serializeAction(a)),
          displayItems: sess.displayItems,
        };
      }

      let alreadyDisplayedText = false;
      if (assistantMsg.content) {
        alreadyDisplayedText = true;
        sess.displayItems.push({
          id: crypto.randomUUID(),
          role: 'assistant',
          content: String(assistantMsg.content),
          ...(finalReasoning ? { reasoning: finalReasoning } : {}),
          time: Date.now(),
        });
      }

      const queuedActions = [];
      for (const tc of toolCalls) {
        if (signal && signal.aborted) {
          return finalizeAborted(stepText || assistantMsg.content || '', finalReasoning, stepStartMsgLen, {
            alreadyDisplayedText,
            abortedActions: queuedActions,
          });
        }
        const tcId = String(tc.id || crypto.randomUUID());
        const fnName = tc.function && tc.function.name ? String(tc.function.name) : '';
        const args = safeJsonParse((tc.function && tc.function.arguments) || '{}', {});
        const tool = this._findTool(fnName);
        if (!tool) {
          sess.messages.push({
            role: 'tool',
            tool_call_id: tcId,
            content: JSON.stringify({ ok: false, error: `未知工具：${fnName}` }),
          });
          continue;
        }

        if (tool.safety === 'read') {
          emit('tool-start', { toolName: fnName, summary: `正在查询 ${fnName}...` });
          let toolResult;
          try {
            const data = await tool.execute(args);
            toolResult = { ok: true, data };
            readLogs.push({ toolName: fnName, ok: true, summary: `已查询 ${fnName}` });
          } catch (err) {
            toolResult = { ok: false, error: err.message };
            readLogs.push({ toolName: fnName, ok: false, summary: `${fnName} 失败: ${err.message}` });
          }
          const logItem = {
            id: crypto.randomUUID(),
            role: 'tool-log',
            toolName: fnName,
            ok: toolResult.ok,
            summary: toolResult.ok ? `只读查询：${fnName}` : `查询失败：${fnName}（${toolResult.error}）`,
            time: Date.now(),
          };
          sess.displayItems.push(logItem);
          emit('tool-log', logItem);
          sess.messages.push({
            role: 'tool',
            tool_call_id: tcId,
            content: JSON.stringify(toolResult),
          });
          if (signal && signal.aborted) {
            return finalizeAborted('', '', stepStartMsgLen, {
              alreadyDisplayedText,
              abortedActions: queuedActions,
            });
          }
          continue;
        }

        // SAFETY === 'action': NEVER auto-execute!
        try {
          const prep = await tool.prepare(args);
          const actionObj = {
            actionId: crypto.randomUUID(),
            sessionId: sess.id,
            toolCallId: tcId,
            toolName: fnName,
            args: prep.normalizedArgs || args,
            title: prep.title,
            summary: prep.summary,
            details: Array.isArray(prep.details) ? prep.details : [],
            risk: prep.risk || 'medium',
            status: 'pending',
            result: null,
            error: '',
            createdAt: Date.now(),
            expiresAt: Date.now() + ACTION_TTL_MS,
          };
          this.pendingActions.set(actionObj.actionId, actionObj);
          queuedActions.push(actionObj);
          newPendingActions.push(actionObj);
          sess.displayItems.push({
            id: crypto.randomUUID(),
            role: 'action',
            actionId: actionObj.actionId,
            time: actionObj.createdAt,
          });
          emit('action', { action: this._serializeAction(actionObj) });
        } catch (err) {
          sess.messages.push({
            role: 'tool',
            tool_call_id: tcId,
            content: JSON.stringify({ ok: false, blocked: true, error: err.message }),
          });
          const logItem = {
            id: crypto.randomUUID(),
            role: 'tool-log',
            toolName: fnName,
            ok: false,
            summary: `已拦截操作：${fnName}（${err.message}）`,
            time: Date.now(),
          };
          sess.displayItems.push(logItem);
          emit('tool-log', logItem);
        }
      }

      if (queuedActions.length > 0) {
        sess.activeTurnActionIds = queuedActions.map((a) => a.actionId);
        sess.updatedAt = Date.now();
        this._saveSessions();
        return {
          sessionId: sess.id,
          reply: String(assistantMsg.content || ''),
          readLogs,
          pendingActions: queuedActions.map((a) => this._serializeAction(a)),
          awaitingConfirmation: true,
          displayItems: sess.displayItems,
        };
      }
    }

    const limitMsg = '已达到本轮工具调用步数上限，请进一步明确你的指令。';
    sess.messages.push({ role: 'assistant', content: limitMsg });
    sess.displayItems.push({ id: crypto.randomUUID(), role: 'assistant', content: limitMsg, time: Date.now() });
    sess.updatedAt = Date.now();
    this._saveSessions();
    return {
      sessionId: sess.id,
      reply: limitMsg,
      readLogs,
      pendingActions: [],
      displayItems: sess.displayItems,
    };
  }

  _prepareChatTurn(sessionId, message) {
    this._pruneExpiredActions();
    const text = String(message || '').trim();
    if (!text) throw new Error('消息内容不能为空');
    const sess = this._getOrCreateSession(sessionId);

    // Prevent mixing new chat while old pending actions still wait on tool_call_id
    const stalePending = (sess.activeTurnActionIds || []).filter((id) => {
      const a = this.pendingActions.get(id);
      return a && a.status === 'pending';
    });
    if (stalePending.length > 0) {
      throw new Error('当前还有待确认的操作，请先点击「确认执行」或「拒绝取消」后再发送新消息');
    }

    if (Array.isArray(sess.activeTurnActionIds) && sess.activeTurnActionIds.length > 0) {
      const answeredIds = new Set(
        sess.messages.filter((m) => m && m.role === 'tool' && m.tool_call_id).map((m) => String(m.tool_call_id))
      );
      for (const id of sess.activeTurnActionIds) {
        const a = this.pendingActions.get(id);
        if (a && a.toolCallId && !answeredIds.has(String(a.toolCallId))) {
          sess.messages.push({
            role: 'tool',
            tool_call_id: a.toolCallId,
            content: JSON.stringify({
              ok: false,
              expired: a.status === 'expired',
              error: a.error || '待确认操作已过期，未执行',
            }),
          });
          answeredIds.add(String(a.toolCallId));
        }
      }
      sess.activeTurnActionIds = [];
    }

    if (sess.title === DEFAULT_SESSION_TITLE && sess.messages.length === 0) {
      sess.title = this._deriveSessionTitle(text);
    }
    sess.messages.push({ role: 'user', content: text });
    sess.displayItems.push({ id: crypto.randomUUID(), role: 'user', content: text, time: Date.now() });
    sess.updatedAt = Date.now();
    this._saveSessions();
    return sess;
  }

  async chat({ sessionId = 'default', message = '' } = {}) {
    const sid = String(sessionId || '').trim() || 'default';
    const run = this._registerRun(sid);
    try {
      const sess = this._prepareChatTurn(sid, message);
      return await this._runToolLoop(sess, { stream: false, signal: run.signal });
    } finally {
      run.cleanup();
    }
  }

  async chatStream({ sessionId = 'default', message = '', onEvent = null, signal = null } = {}) {
    const sid = String(sessionId || '').trim() || 'default';
    const run = this._registerRun(sid, signal);
    try {
      const sess = this._prepareChatTurn(sid, message);
      return await this._runToolLoop(sess, { stream: true, signal: run.signal, onEvent });
    } finally {
      run.cleanup();
    }
  }

  async _executeDecision({ sessionId = 'default', actionId = '', decision = '', stream = false, onEvent = null, signal = null } = {}) {
    this._pruneExpiredActions();
    const sid = String(sessionId || '').trim() || 'default';
    const act = this.pendingActions.get(String(actionId || ''));
    if (!act || act.sessionId !== sid) {
      const err = new Error('未找到对应的待确认操作');
      err.statusCode = 404;
      throw err;
    }
    if (act.status === 'expired') {
      const err = new Error('该操作确认已超时失效，请重新发起请求');
      err.statusCode = 409;
      throw err;
    }
    if (act.status !== 'pending') {
      const err = new Error(`该操作已处理（状态：${act.status}），不可重复执行`);
      err.statusCode = 409;
      throw err;
    }
    const mode = decision === 'approve' ? 'approve' : decision === 'reject' ? 'reject' : '';
    if (!mode) {
      const err = new Error('无效的决策参数（仅支持 approve / reject）');
      err.statusCode = 400;
      throw err;
    }

    act.status = 'processing';
    const sess = this._getOrCreateSession(sid);
    let toolPayload;
    if (mode === 'reject') {
      act.status = 'rejected';
      toolPayload = { ok: false, cancelled: true, message: '用户拒绝执行此操作' };
      act.result = toolPayload;
    } else {
      const tool = this._findTool(act.toolName);
      if (!tool) {
        act.status = 'failed';
        act.error = `未知工具：${act.toolName}`;
        toolPayload = { ok: false, error: act.error };
      } else if (this.isDemoMode() && !(act.toolName === 'toggle_feature' && act.args && act.args.feature === 'demo_mode')) {
        act.status = 'failed';
        act.error = '演示模式下禁止执行真实写入、删除或设备控制操作';
        toolPayload = { ok: false, error: act.error };
      } else {
        try {
          const data = await tool.execute(act.args);
          act.status = 'executed';
          toolPayload = { ok: true, data };
          act.result = toolPayload;
        } catch (err) {
          act.status = 'failed';
          act.error = err.message;
          toolPayload = { ok: false, error: err.message };
        }
      }
    }

    sess.messages.push({
      role: 'tool',
      tool_call_id: act.toolCallId,
      content: JSON.stringify(toolPayload),
    });
    sess.updatedAt = Date.now();
    this._saveSessions();

    const serializedAct = this._serializeAction(act);
    if (typeof onEvent === 'function') {
      try { onEvent('action-updated', { action: serializedAct }); } catch (_) {}
    }

    const remainingPending = (sess.activeTurnActionIds || []).filter((id) => {
      const a = this.pendingActions.get(id);
      return a && (a.status === 'pending' || a.status === 'processing');
    });

    if (remainingPending.length > 0) {
      return {
        action: serializedAct,
        awaitingConfirmation: true,
        remainingCount: remainingPending.length,
        displayItems: sess.displayItems,
      };
    }

    sess.activeTurnActionIds = [];
    const run = this._registerRun(sess.id, signal);
    try {
      const followUp = await this._runToolLoop(sess, { stream, signal: run.signal, onEvent });
      return {
        action: serializedAct,
        ...followUp,
      };
    } finally {
      run.cleanup();
    }
  }

  async decideAction({ sessionId = 'default', actionId = '', decision = '' } = {}) {
    return this._executeDecision({ sessionId, actionId, decision, stream: false });
  }

  async decideActionStream({ sessionId = 'default', actionId = '', decision = '', onEvent = null, signal = null } = {}) {
    return this._executeDecision({ sessionId, actionId, decision, stream: true, onEvent, signal });
  }

  resetAll() {
    for (const [, entry] of this.activeControllers.entries()) {
      entry.aborted = true;
      try { entry.controller.abort(new Error('FACTORY_RESET')); } catch (_) {}
    }
    this.activeControllers.clear();
    this.sessions.clear();
    this.pendingActions.clear();
    this.configStore.config = this.configStore._normalize({});
    try {
      if (this.sessionsPath && fs.existsSync(this.sessionsPath)) fs.unlinkSync(this.sessionsPath);
    } catch (_) {}
    try {
      if (this.configStore.configPath && fs.existsSync(this.configStore.configPath)) fs.unlinkSync(this.configStore.configPath);
    } catch (_) {}
    return { ok: true };
  }
}

module.exports = {
  AiConfigStore,
  AiAssistantService,
  normalizeChatCompletionsUrl,
  OFFICIAL_UPLOAD_DIR,
  MEDIA_EXTENSIONS,
};
