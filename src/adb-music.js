'use strict';

const EventEmitter = require('events');
const zlib = require('zlib');
const { execFile } = require('child_process');
const {
  PC_LOCAL_SERIAL,
  resolvePcAppDisplayName,
  lookupLocalNeteaseTrack,
  normalizeTrackMatchText,
  stripTrackBrackets,
  splitArtistTokens,
  scoreTrackCandidate,
  WindowsPcMusicProvider,
} = require('./pc-music');

const VALID_LYRICS_PROVIDERS = new Set(['auto', 'netease', 'kugou', 'qq', 'lrclib']);
const KRC_XOR_KEY = Buffer.from([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105]);
const KRC_MAX_BYTES = 2 * 1024 * 1024;

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&');
}

function decryptKrcBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 5 || buf.length > KRC_MAX_BYTES) return '';
  if (buf.subarray(0, 4).toString('ascii') !== 'krc1') return '';
  const enc = buf.subarray(4);
  const dec = Buffer.allocUnsafe(enc.length);
  for (let i = 0; i < enc.length; i += 1) {
    dec[i] = enc[i] ^ KRC_XOR_KEY[i & 15];
  }
  try {
    return zlib.inflateSync(dec, { maxOutputLength: KRC_MAX_BYTES }).toString('utf8');
  } catch (_) {
    return '';
  }
}

function parseKrcLyrics(krcText) {
  if (!krcText || typeof krcText !== 'string') return [];
  const rawLines = krcText.replace(/^\uFEFF/, '').split(/\r?\n/);

  let transLines = [];
  for (const rawLine of rawLines) {
    const lm = rawLine.trim().match(/^\[language:([A-Za-z0-9+/=]+)\]$/);
    if (!lm) continue;
    try {
      const langJson = JSON.parse(Buffer.from(lm[1], 'base64').toString('utf8'));
      const contentArr = Array.isArray(langJson && langJson.content) ? langJson.content : [];
      const transEntry = contentArr.find((c) => c && Number(c.type) === 1 && Array.isArray(c.lyricContent));
      if (transEntry) {
        transLines = transEntry.lyricContent.map((row) => (
          Array.isArray(row) ? row.join('').trim() : String(row || '').trim()
        ));
      }
    } catch (_) {}
    break;
  }

  const lines = [];
  const wordRe = /<(\d+),(\d+),(\d+)>([\s\S]*?)(?=<\d+,\d+,\d+>|$)/g;
  let vocalIdx = 0;
  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    const m = line.match(/^\[(\d+),(\d+)\](.*)$/);
    if (!m) continue;
    const lineTimeMs = Number(m[1]) || 0;
    const lineDurMs = Number(m[2]) || 0;
    const body = m[3] || '';
    const words = [];
    let fullText = '';
    wordRe.lastIndex = 0;
    let wm;
    while ((wm = wordRe.exec(body)) !== null) {
      const relTime = Number(wm[1]) || 0;
      const wDur = Number(wm[2]) || 0;
      const wText = wm[4] || '';
      if (!wText) continue;
      words.push({ timeMs: lineTimeMs + relTime, durationMs: wDur, text: wText });
      fullText += wText;
    }
    if (words.length === 0) {
      fullText = body.replace(/<\d+,\d+,\d+>/g, '').trim();
    }
    const transText = transLines[vocalIdx] || '';
    vocalIdx += 1;
    if (!fullText.trim()) continue;
    let effectiveDurMs = lineDurMs;
    if (effectiveDurMs <= 0 && words.length > 0) {
      const last = words[words.length - 1];
      const derived = (last.timeMs + last.durationMs) - lineTimeMs;
      if (derived > 0) effectiveDurMs = derived;
    }
    lines.push({
      timeMs: lineTimeMs,
      durationMs: effectiveDurMs,
      text: fullText,
      words: words.length > 0 ? words : undefined,
      ...(transText ? { translation: transText } : {}),
    });
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);
  return lines.slice(0, LYRIC_MAX_LINES);
}

const APP_FUNCTION_PKG = 'com.vivo.musicwidgetmix';
const MEDIA_CONTROL_PREFIX = 'com.vivo.musicwidgetmix.appfunctions.MediaControlFunctions#';

const APP_FUNCTION_METHODS = Object.freeze([
  'getPlaybackState',
  'getLyrics',
  'play',
  'pause',
  'next',
  'previous',
  'toggleFavorite',
  'seekTo',
  'switchLoopMode',
]);

const MUSIC_APP_NAMES = Object.freeze({
  'com.netease.cloudmusic': '网易云音乐',
  'com.netease.cloudmusic.lite': '网易云音乐',
  'com.hihonor.cloudmusic': '网易云音乐',
  'com.tencent.qqmusic': 'QQ 音乐',
  'com.kugou.android': '酷狗音乐',
  'cn.kuwo.player': '酷我音乐',
  'com.android.bbkmusic': 'i 音乐',
  'com.vivo.musicwidgetmix': '原子随身听',
  'com.heytap.music': '音乐',
  'com.miui.player': '小米音乐',
  'com.huawei.music': '华为音乐',
  'com.luna.music': '汽水音乐',
  'com.spotify.music': 'Spotify',
  'com.apple.android.music': 'Apple Music',
  'com.google.android.apps.youtube.music': 'YouTube Music',
  'tv.danmaku.bili': '哔哩哔哩',
  'com.ximalaya.ting.android': '喜马拉雅',
});

const UNSUPPORTED_TTL_MS = 5 * 60 * 1000;
const COVER_CACHE_MAX = 40;
const APP_ICON_CACHE_MAX = 20;
const APP_ICON_NEG_TTL_MS = 10 * 60 * 1000;
const ENRICH_CACHE_MAX = 40;
const COVER_NEG_TTL_MS = 5 * 60 * 1000;
const COVER_MAX_BYTES = 2 * 1024 * 1024;
const LYRIC_MAX_LINES = 500;
const LOOP_MODE_LABELS = Object.freeze({
  1: '列表循环',
  2: '单曲循环',
  3: '随机播放',
});

function resolveNextLoopModeAfterSwitch(returnedRaw, prevMode = null) {
  const n = _toNum(returnedRaw, null);
  if (n === 1 || n === 2 || n === 3) {
    // MusicWidgetMix returns the old mode (v3.t) before applying w1(v3), which cycles 1->2->3->1
    return (n % 3) + 1;
  }
  const p = _toNum(prevMode, null);
  if (p === 1 || p === 2 || p === 3) {
    return (p % 3) + 1;
  }
  return 1;
}
const NETEASE_HEADERS = Object.freeze({
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Referer: 'https://music.163.com/',
});
const STATE_NAME_TO_CODE = Object.freeze({
  NONE: 0,
  STOPPED: 1,
  PAUSED: 2,
  PLAYING: 3,
  FAST_FORWARDING: 4,
  REWINDING: 5,
  BUFFERING: 6,
  ERROR: 7,
  CONNECTING: 8,
  SKIPPING_TO_PREVIOUS: 9,
  SKIPPING_TO_NEXT: 10,
  SKIPPING_TO_QUEUE_ITEM: 11,
});
const PLAYBACK_STATE_FIELDS = [
  'isPlaying',
  'trackName',
  'artistName',
  'albumName',
  'position',
  'duration',
  'packageName',
  'isFavorite',
  'artUri',
  'loopMode',
];
const MEDIA_SESSION_DUMP_CMD = 'dumpsys media_session; echo __VC_UPTIME__; cat /proc/uptime';

function resolveAppDisplayName(pkg = '') {
  const key = String(pkg || '').trim();
  if (!key) return '';
  if (MUSIC_APP_NAMES[key]) return MUSIC_APP_NAMES[key];
  const lower = key.toLowerCase();
  if (MUSIC_APP_NAMES[lower]) return MUSIC_APP_NAMES[lower];
  return resolvePcAppDisplayName(key) || key;
}

function buildTrackKey(trackName = '', artistName = '', packageName = '') {
  const t = String(trackName || '').trim().toLowerCase();
  const a = String(artistName || '').trim().toLowerCase();
  const p = String(packageName || '').trim().toLowerCase();
  if (!t && !a) return '';
  return `${p}|${t}|${a}`;
}

function _cleanSearchTitle(title = '') {
  const raw = String(title || '').trim();
  if (!raw) return '';
  const cleaned = raw
    .replace(/\s*[\(\（\[【][^\)\）\]】]*[\)\）\]】]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || raw;
}

function _shellSingleQuote(str) {
  return `'${String(str).replace(/'/g, "'\\''")}'`;
}

function _detectImageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  if (
    buf.length >= 12 &&
    buf.slice(0, 4).toString('ascii') === 'RIFF' &&
    buf.slice(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return '';
}

function pickBestApkIconEntry(entryListText = '') {
  const lines = String(entryListText || '').split(/\r?\n/);
  const candidates = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Support both `zipinfo -1` plain paths and `unzip -l` formatted rows
    const pathMatch = line.match(/(res\/[^\s]+\.(?:png|webp))$/i);
    if (!pathMatch) continue;
    const entry = pathMatch[1];
    const base = entry.slice(entry.lastIndexOf('/') + 1).toLowerCase();
    if (!/(ic_launcher|launcher_icon|app_icon)/i.test(base)) continue;
    if (/(background|foreground|monochrome|mask|_bg\.|_fg\.)/i.test(base)) continue;

    let score = 0;
    if (/xxxhdpi/i.test(entry)) score += 60;
    else if (/xxhdpi/i.test(entry)) score += 50;
    else if (/xhdpi/i.test(entry)) score += 40;
    else if (/hdpi/i.test(entry)) score += 30;
    else if (/mdpi/i.test(entry)) score += 20;
    else if (/ldpi/i.test(entry)) score += 5;

    if (/^res\/mipmap/i.test(entry)) score += 25;
    else if (/^res\/drawable/i.test(entry)) score += 10;

    if (/^ic_launcher\.(png|webp)$/.test(base)) score += 30;
    else if (/^ic_launcher_round\.(png|webp)$/.test(base)) score += 26;
    else if (/^app_icon\.(png|webp)$/.test(base)) score += 24;
    else if (/^launcher_icon\.(png|webp)$/.test(base)) score += 20;

    if (/\.png$/i.test(base)) score += 3;
    candidates.push({ entry, score });
  }
  if (!candidates.length) return '';
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].entry;
}

function _buildDemoAppIconSvg() {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
      '<rect width="64" height="64" rx="16" fill="#e11d48"/>' +
      '<circle cx="32" cy="32" r="18" fill="none" stroke="#fff" stroke-width="3.5"/>' +
      '<path d="M29 24l12 8-12 8V24z" fill="#fff"/>' +
    '</svg>',
    'utf8'
  );
}
const DEMO_APP_ICON_BUFFER = _buildDemoAppIconSvg();

function _unescapeGenericString(raw) {
  return String(raw)
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

function _stripMatchingQuotes(val) {
  const s = String(val || '').trim();
  if (s.length >= 2) {
    if ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'")) {
      return _unescapeGenericString(s.slice(1, -1));
    }
  }
  return s;
}

function _parseJsonObjectCandidate(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object') return obj;
    } catch (_) {}
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const slice = trimmed.slice(firstBrace, lastBrace + 1);
    try {
      const obj = JSON.parse(slice);
      if (obj && typeof obj === 'object') return obj;
    } catch (_) {}
  }
  return null;
}

function _extractBalancedBlock(text, startIdx, openCh = '{', closeCh = '}') {
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === openCh) {
      depth += 1;
    } else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return text.slice(startIdx, i + 1);
    }
  }
  return '';
}

function _extractGenericProperty(block, propName) {
  const re = new RegExp(`["']?${propName}["']?\\s*:\\s*\\[`);
  const m = re.exec(block);
  if (!m) return { found: false, value: undefined };
  const arrStart = m.index + m[0].length - 1;
  const arrStr = _extractBalancedBlock(block, arrStart, '[', ']');
  if (!arrStr) return { found: false, value: undefined };
  const inner = arrStr.slice(1, -1).trim();
  if (!inner) return { found: true, value: '' };

  if (inner[0] === '"') {
    let out = '';
    let i = 1;
    while (i < inner.length) {
      const ch = inner[i];
      if (ch === '\\' && i + 1 < inner.length) {
        const next = inner[i + 1];
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else if (next === '"') out += '"';
        else if (next === '\\') out += '\\';
        else out += next;
        i += 2;
        continue;
      }
      if (ch === '"') break;
      out += ch;
      i += 1;
    }
    return { found: true, value: out };
  }
  if (/^(true|false)$/i.test(inner)) {
    return { found: true, value: inner.toLowerCase() === 'true' };
  }
  if (/^-?\d+(?:\.\d+)?$/.test(inner)) {
    return { found: true, value: Number(inner) };
  }
  return { found: true, value: inner };
}

function _normalizeAppFunctionResultObject(obj) {
  if (!obj || typeof obj !== 'object') return null;
  let rv = obj.androidAppfunctionsReturnValue;
  if (rv === undefined) rv = obj['android.app.appfunctions.returnValue'];
  if (rv === undefined && obj.properties && typeof obj.properties === 'object') {
    rv = obj.properties.androidAppfunctionsReturnValue;
    if (rv === undefined) rv = obj.properties['android.app.appfunctions.returnValue'];
  }
  if (rv === undefined && obj.result && typeof obj.result === 'object') {
    rv =
      obj.result.androidAppfunctionsReturnValue !== undefined
        ? obj.result.androidAppfunctionsReturnValue
        : obj.result['android.app.appfunctions.returnValue'] !== undefined
          ? obj.result['android.app.appfunctions.returnValue']
          : obj.result;
  }
  if (rv === undefined) rv = obj;
  if (Array.isArray(rv)) {
    rv = rv[0];
  }
  if (!rv || typeof rv !== 'object') return null;

  const src = rv.properties && typeof rv.properties === 'object' ? rv.properties : rv;
  const unwrap = (v) => (Array.isArray(v) ? v[0] : v);
  const hasCode = Object.prototype.hasOwnProperty.call(src, 'code');
  const hasData = Object.prototype.hasOwnProperty.call(src, 'data');
  const hasMsg = Object.prototype.hasOwnProperty.call(src, 'message');
  if (hasCode || hasData || hasMsg) {
    const code = unwrap(src.code);
    const message = unwrap(src.message);
    const data = unwrap(src.data);
    const codeNum = code === undefined || code === null || code === '' ? 0 : Number(code);
    return {
      ok: Number.isFinite(codeNum) ? codeNum === 0 : true,
      code: Number.isFinite(codeNum) ? codeNum : 0,
      message: message == null ? '' : String(message),
      data: data === undefined ? null : data,
    };
  }
  return null;
}

function parseAppFunctionOutput(stdout = '') {
  const text = String(stdout || '').trim();
  if (!text) {
    return { ok: false, unsupported: false, code: -1, message: '', data: null, error: '空响应' };
  }

  const unsupportedRe =
    /(Unknown command|Can't find service|service\s+app_function\s+not\s+found|No such file or directory|app_function:\s*not found|Command not found|is not supported)/i;
  if (unsupportedRe.test(text)) {
    return {
      ok: false,
      unsupported: true,
      code: -1,
      message: '',
      data: null,
      error: text.split(/\r?\n/)[0].slice(0, 200),
    };
  }

  const hardErrorRe = /(SecurityException|AppFunctionException|IllegalArgumentException|Function not found|not found\b|^Error:|^Exception:)/im;
  if (hardErrorRe.test(text)) {
    const maybeJson = _parseJsonObjectCandidate(text);
    const norm = _normalizeAppFunctionResultObject(maybeJson);
    if (!norm) {
      return {
        ok: false,
        unsupported: /Function not found|SecurityException/i.test(text),
        code: -1,
        message: '',
        data: null,
        error: text.split(/\r?\n/)[0].slice(0, 200),
      };
    }
  }

  // 1. Direct JSON or JSON embedded in stdout (supports Android 17 androidAppfunctionsReturnValue array + returnValue object)
  const jsonObj = _parseJsonObjectCandidate(text);
  if (jsonObj) {
    const norm = _normalizeAppFunctionResultObject(jsonObj);
    if (norm) {
      return norm.ok
        ? { ...norm, unsupported: false, error: '' }
        : { ...norm, unsupported: false, error: norm.message || `错误码 ${norm.code}` };
    }
  }

  // 2. Android GenericDocument.toString() nested properties block
  const rvKeyIdx =
    text.indexOf('androidAppfunctionsReturnValue') >= 0
      ? text.indexOf('androidAppfunctionsReturnValue')
      : text.indexOf('android.app.appfunctions.returnValue');
  let searchBlock = text;
  if (rvKeyIdx >= 0) {
    const braceIdx = text.indexOf('{', rvKeyIdx);
    if (braceIdx >= 0) {
      const extracted = _extractBalancedBlock(text, braceIdx, '{', '}');
      if (extracted) searchBlock = extracted;
    }
  }
  if (/properties\s*:\s*\{/i.test(searchBlock) || rvKeyIdx >= 0) {
    const codeP = _extractGenericProperty(searchBlock, 'code');
    const msgP = _extractGenericProperty(searchBlock, 'message');
    const dataP = _extractGenericProperty(searchBlock, 'data');
    if (codeP.found || msgP.found || dataP.found) {
      const codeNum = codeP.found ? Number(codeP.value) : 0;
      const ok = Number.isFinite(codeNum) ? codeNum === 0 : true;
      const message = msgP.found && msgP.value != null ? String(msgP.value) : '';
      const data = dataP.found ? dataP.value : null;
      return {
        ok,
        unsupported: false,
        code: Number.isFinite(codeNum) ? codeNum : 0,
        message,
        data,
        error: ok ? '' : message || `错误码 ${codeNum}`,
      };
    }
  }

  // 3. Key=value fallback (e.g. GetPlaybackStateResult(code=0, message=ok, data=...))
  const codeKv = text.match(/\bcode\s*=\s*(-?\d+)/i);
  if (codeKv) {
    const codeNum = Number(codeKv[1]);
    const msgKv = text.match(/\bmessage\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\)\r\n]+))/i);
    const dataKv = text.match(/\bdata\s*=\s*("([^"\\]|\\.)*"|.+?)(?=,\s*(?:code|message)\s*=|\)\s*$|\r?\n|$)/i);
    const message = msgKv ? String(msgKv[1] ?? msgKv[2] ?? msgKv[3] ?? '').trim() : '';
    let data = dataKv ? String(dataKv[1] || '').trim() : null;
    if (data && data.startsWith('"') && data.endsWith('"')) {
      data = _unescapeGenericString(data.slice(1, -1));
    }
    const ok = codeNum === 0;
    return {
      ok,
      unsupported: false,
      code: codeNum,
      message,
      data,
      error: ok ? '' : message || `错误码 ${codeNum}`,
    };
  }

  return {
    ok: false,
    unsupported: false,
    code: -1,
    message: '',
    data: null,
    error: `无法解析 AppFunction 响应: ${text.slice(0, 140)}`,
  };
}

function _toBool(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val || '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function _toNum(val, fallback = 0) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function _parseKotlinPlaybackStateBody(body = '') {
  const out = {};
  const anchorRe = new RegExp(`(?:^|,\\s*)(${PLAYBACK_STATE_FIELDS.join('|')})=`, 'g');
  const anchors = [];
  let m;
  while ((m = anchorRe.exec(body)) !== null) {
    anchors.push({
      key: m[1],
      matchStart: m.index,
      valueStart: m.index + m[0].length,
    });
  }
  if (!anchors.length) return null;
  for (let i = 0; i < anchors.length; i += 1) {
    const cur = anchors[i];
    const end = i + 1 < anchors.length ? anchors[i + 1].matchStart : body.length;
    const rawVal = body.slice(cur.valueStart, end).trim();
    const val = _stripMatchingQuotes(rawVal);
    out[cur.key] = val === 'null' ? '' : val;
  }
  return out;
}

function parsePlaybackStateData(raw) {
  const empty = {
    hasTrack: false,
    isPlaying: false,
    trackName: '',
    artistName: '',
    albumName: '',
    positionMs: 0,
    durationMs: 0,
    packageName: '',
    isFavorite: false,
    artUri: '',
    loopMode: null,
  };

  let obj = null;
  if (raw && typeof raw === 'object') {
    obj = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return empty;
    const parsedJson = _parseJsonObjectCandidate(trimmed);
    if (parsedJson) {
      obj = parsedJson;
    } else if (/MediaPlaybackState\s*\(/i.test(trimmed)) {
      const startIdx = trimmed.indexOf('(');
      const endIdx = trimmed.lastIndexOf(')');
      if (startIdx >= 0 && endIdx > startIdx) {
        obj = _parseKotlinPlaybackStateBody(trimmed.slice(startIdx + 1, endIdx));
      }
    }
  }

  if (!obj || typeof obj !== 'object') return empty;

  const trackName = String(obj.trackName || obj.title || '').trim();
  const artistName = String(obj.artistName || obj.artist || '').trim();
  const albumName = String(obj.albumName || obj.album || '').trim();
  const packageName = String(obj.packageName || obj.pkg || '').trim();
  const positionMs = Math.max(0, Math.round(_toNum(obj.position !== undefined ? obj.position : obj.positionMs, 0)));
  const durationMs = Math.max(0, Math.round(_toNum(obj.duration !== undefined ? obj.duration : obj.durationMs, 0)));
  const isPlaying = _toBool(obj.isPlaying);
  const isFavorite = _toBool(obj.isFavorite);
  const artUri = String(obj.artUri || obj.albumArtUri || '').trim();
  const loopRaw = obj.loopMode;
  const loopMode = loopRaw === undefined || loopRaw === null || loopRaw === '' ? null : _toNum(loopRaw, null);

  return {
    hasTrack: Boolean(trackName || artistName),
    isPlaying,
    trackName,
    artistName,
    albumName,
    positionMs,
    durationMs,
    packageName,
    isFavorite,
    artUri,
    loopMode,
  };
}

function parseDeviceLyricsPayload(raw = '') {
  const empty = { lines: [], songId: '', sourcePkg: '', isJson: false };
  if (!raw) return empty;
  if (typeof raw === 'object') {
    return _parseStructuredLyricsObject(raw, '');
  }
  const text = String(raw || '').trim();
  if (!text) return empty;

  // Match raw JSON {...} or "<packageName>{...}" returned by vivo MusicWidgetMix
  const prefixedMatch = text.match(/^([A-Za-z0-9_.\-]+)?\s*(\{[\s\S]*\})$/);
  if (prefixedMatch) {
    const sourcePkg = prefixedMatch[1] ? String(prefixedMatch[1]).trim() : '';
    const jsonText = prefixedMatch[2];
    try {
      const obj = JSON.parse(jsonText);
      if (
        obj &&
        typeof obj === 'object' &&
        (Array.isArray(obj.lyricLines) ||
          Object.prototype.hasOwnProperty.call(obj, 'rawLyric') ||
          Object.prototype.hasOwnProperty.call(obj, 'songId') ||
          Object.prototype.hasOwnProperty.call(obj, 'id'))
      ) {
        return _parseStructuredLyricsObject(obj, sourcePkg);
      }
    } catch (_) {
      // fall through to standard LRC parser
    }
  }

  return {
    lines: _parsePlainOrLrcLyrics(text),
    songId: '',
    sourcePkg: '',
    isJson: false,
  };
}

function _parseStructuredLyricsObject(obj, sourcePkg = '') {
  const songIdRaw = obj.songId !== undefined && obj.songId !== null && obj.songId !== ''
    ? obj.songId
    : obj.id !== undefined && obj.id !== null && obj.id !== ''
      ? obj.id
      : '';
  const songId = songIdRaw === '' ? '' : String(songIdRaw).trim();
  const entries = [];

  if (Array.isArray(obj.lyricLines)) {
    for (const item of obj.lyricLines) {
      if (!item || typeof item !== 'object') continue;
      const rawContent = item.content !== undefined ? item.content : item.text !== undefined ? item.text : item.lyric;
      const text = String(rawContent || '').trim();
      if (!text) continue;
      const timeRaw =
        item.startTime !== undefined ? item.startTime : item.timeMs !== undefined ? item.timeMs : item.time;
      const timeMs = Math.max(0, Math.round(_toNum(timeRaw, 0)));
      const transRaw =
        item.translation !== undefined
          ? item.translation
          : item.translate !== undefined
            ? item.translate
            : item.subContent !== undefined
              ? item.subContent
              : item.tcontent;
      const translation = String(transRaw || '').trim();
      entries.push({ timeMs, text, translation });
    }
  }

  if (entries.length > 0) {
    entries.sort((a, b) => a.timeMs - b.timeMs);
    const merged = [];
    for (const item of entries) {
      const prev = merged[merged.length - 1];
      if (prev && Math.abs(prev.timeMs - item.timeMs) <= 20) {
        if (prev.text !== item.text && !prev.translation) {
          prev.translation = item.text;
        }
        continue;
      }
      merged.push(item);
      if (merged.length >= LYRIC_MAX_LINES) break;
    }
    return { lines: merged, songId, sourcePkg, isJson: true };
  }

  const rawLyric = typeof obj.rawLyric === 'string' ? obj.rawLyric.trim() : '';
  if (rawLyric) {
    return { lines: _parsePlainOrLrcLyrics(rawLyric), songId, sourcePkg, isJson: true };
  }

  return { lines: [], songId, sourcePkg, isJson: true };
}

function parseLrcLyrics(lrcText = '') {
  if (typeof lrcText === 'object' && lrcText !== null) {
    return parseDeviceLyricsPayload(lrcText).lines;
  }
  const raw = String(lrcText || '').trim();
  if (!raw) return [];
  const structured = raw.match(/^([A-Za-z0-9_.\-]+)?\s*(\{[\s\S]*\})$/);
  if (structured) {
    const parsed = parseDeviceLyricsPayload(raw);
    if (parsed.isJson) return parsed.lines;
  }
  return _parsePlainOrLrcLyrics(raw);
}

function _parsePlainOrLrcLyrics(lrcText = '') {
  const raw = String(lrcText || '');
  if (!raw.trim()) return [];
  const lines = raw.split(/\r?\n/);
  let offsetMs = 0;
  const entries = [];
  const metaRe = /^\[(ti|ar|al|by|re|ve|length|id|total|kana|hash):/i;
  const offsetRe = /^\[offset:\s*([+-]?\d+)\s*\]/i;
  const timeTagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const om = line.match(offsetRe);
    if (om) {
      offsetMs = Number(om[1]) || 0;
      continue;
    }
    if (metaRe.test(line)) continue;

    timeTagRe.lastIndex = 0;
    const tags = [];
    let m;
    while ((m = timeTagRe.exec(line)) !== null) {
      const min = Number(m[1]) || 0;
      const sec = Number(m[2]) || 0;
      const fracStr = m[3] || '';
      let ms = 0;
      if (fracStr.length === 1) ms = Number(fracStr) * 100;
      else if (fracStr.length === 2) ms = Number(fracStr) * 10;
      else if (fracStr.length >= 3) ms = Number(fracStr.slice(0, 3));
      const total = Math.max(0, min * 60000 + sec * 1000 + ms + offsetMs);
      tags.push(total);
    }
    if (!tags.length) continue;

    const text = line.replace(timeTagRe, '').trim();
    if (!text) continue;
    for (const timeMs of tags) {
      entries.push({ timeMs, text, translation: '' });
    }
  }

  if (!entries.length) {
    const plain = lines
      .map((l) => l.trim())
      .filter((l) => l && !metaRe.test(l) && !offsetRe.test(l))
      .slice(0, LYRIC_MAX_LINES);
    return plain.map((text, idx) => ({ timeMs: idx * 4000, text, translation: '', untimed: true }));
  }

  entries.sort((a, b) => a.timeMs - b.timeMs);

  const merged = [];
  for (const item of entries) {
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(prev.timeMs - item.timeMs) <= 20) {
      if (prev.text !== item.text && !prev.translation) {
        prev.translation = item.text;
      }
      continue;
    }
    merged.push(item);
    if (merged.length >= LYRIC_MAX_LINES) break;
  }
  return merged;
}

function parseYrcLyrics(yrcText = '') {
  const raw = String(yrcText || '').trim();
  if (!raw) return [];
  const lines = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] === '{') continue;
    const m = line.match(/^\[(\d+),(\d+)\](.*)$/);
    if (!m) continue;
    const lineTimeMs = Number(m[1]) || 0;
    const lineDurMs = Number(m[2]) || 0;
    const body = m[3] || '';
    const words = [];
    const wordRe = /\((\d+),(\d+),(\d+)\)([\s\S]*?)(?=\(\d+,\d+,\d+\)|$)/g;
    let wm;
    let fullText = '';
    while ((wm = wordRe.exec(body)) !== null) {
      const wTime = Number(wm[1]) || 0;
      const wDur = Number(wm[2]) || 0;
      const wText = wm[4] || '';
      if (!wText) continue;
      words.push({ timeMs: wTime, durationMs: wDur, text: wText });
      fullText += wText;
    }
    const trimmed = fullText.trim();
    if (!trimmed) continue;
    let effectiveDurMs = lineDurMs;
    if (effectiveDurMs <= 0 && words.length > 0) {
      const lastW = words[words.length - 1];
      const derived = (lastW.timeMs + lastW.durationMs) - lineTimeMs;
      if (derived > 0) effectiveDurMs = derived;
    }
    lines.push({
      timeMs: lineTimeMs,
      durationMs: effectiveDurMs,
      text: fullText,
      words: words.length > 0 ? words : undefined,
    });
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);
  return lines.slice(0, LYRIC_MAX_LINES);
}

function mergeYrcWithTranslation(yrcText = '', transLrc = '') {
  const mainLines = parseYrcLyrics(yrcText);
  if (!mainLines.length) return [];
  const transLines = parseLrcLyrics(transLrc).filter((l) => !l.untimed && l.text);
  if (!transLines.length) return mainLines;

  let tIdx = 0;
  for (const line of mainLines) {
    while (tIdx < transLines.length && transLines[tIdx].timeMs < line.timeMs - 800) {
      tIdx += 1;
    }
    let best = null;
    let bestDiff = 801;
    for (let j = tIdx; j < transLines.length; j += 1) {
      const diff = Math.abs(transLines[j].timeMs - line.timeMs);
      if (transLines[j].timeMs > line.timeMs + 800) break;
      if (diff < bestDiff) {
        bestDiff = diff;
        best = transLines[j];
      }
    }
    if (best && best.text && best.text.trim() !== line.text.trim()) {
      line.translation = best.text;
    }
  }
  return mainLines;
}

function mergeLrcWithTranslation(mainLrc = '', transLrc = '') {
  const mainLines = parseLrcLyrics(mainLrc);
  if (!mainLines.length) return [];
  const transLines = parseLrcLyrics(transLrc).filter((l) => !l.untimed && l.text);
  if (!transLines.length) return mainLines;

  let tIdx = 0;
  for (const line of mainLines) {
    if (line.untimed || line.translation) continue;
    while (tIdx < transLines.length && transLines[tIdx].timeMs < line.timeMs - 120) {
      tIdx += 1;
    }
    let best = null;
    let bestDiff = 121;
    for (let j = tIdx; j < transLines.length; j += 1) {
      const diff = Math.abs(transLines[j].timeMs - line.timeMs);
      if (transLines[j].timeMs > line.timeMs + 120) break;
      if (diff < bestDiff) {
        bestDiff = diff;
        best = transLines[j];
      }
    }
    if (best && best.text && best.text !== line.text) {
      line.translation = best.text;
    }
  }
  return mainLines;
}

function _parsePlaybackStateCode(stateBody = '') {
  const namedWithCode = stateBody.match(/\bstate=([A-Z_]+)\((\d+)\)/i);
  if (namedWithCode) return Number(namedWithCode[2]) || 0;
  const numeric = stateBody.match(/\bstate=(\d+)/i);
  if (numeric) return Number(numeric[1]) || 0;
  const namedOnly = stateBody.match(/\bstate=([A-Z_]+)/i);
  if (namedOnly) {
    const code = STATE_NAME_TO_CODE[String(namedOnly[1]).toUpperCase()];
    return code !== undefined ? code : 0;
  }
  return 0;
}

function _extractUptimeMsFromOutput(text = '') {
  const markerIdx = text.indexOf('__VC_UPTIME__');
  if (markerIdx < 0) return { dumpText: text, uptimeMs: 0 };
  const dumpText = text.slice(0, markerIdx);
  const tail = text.slice(markerIdx + '__VC_UPTIME__'.length).trim();
  const m = tail.match(/^(\d+(?:\.\d+)?)/);
  const uptimeMs = m ? Math.round(Number(m[1]) * 1000) : 0;
  return { dumpText, uptimeMs };
}

function parseDumpsysMediaSession(stdout = '', options = {}) {
  const rawText = String(stdout || '');
  if (!rawText.trim()) return null;
  const split = _extractUptimeMsFromOutput(rawText);
  const text = split.dumpText;
  const explicitUptime = Number(options && options.uptimeMs) || 0;
  const uptimeMs = explicitUptime > 0 ? explicitUptime : split.uptimeMs;

  const lines = text.split(/\r?\n/);
  const sessions = [];
  let current = null;

  const flush = () => {
    if (current) sessions.push(current);
    current = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const headerMatch =
      rawLine.match(/^\s{2,8}([A-Za-z0-9_.\-]+)\s+([A-Za-z0-9_.\-/:]+)\s+\(userId=/) ||
      rawLine.match(/^\s{2,8}(?:MediaSession|Session)\s+([A-Za-z0-9_.\-]+)\/([A-Za-z0-9_.\-/:]+)\s+\(userId=/);
    if (headerMatch && !rawLine.includes('controller=')) {
      flush();
      current = {
        packageName: headerMatch[1],
        tag: headerMatch[2],
        active: false,
        stateCode: 0,
        positionMs: 0,
        updatedAtMs: 0,
        speed: 1,
        trackName: '',
        artistName: '',
        albumName: '',
        durationMs: 0,
        artUri: '',
      };
      continue;
    }

    if (!current) {
      const pkgLine = trimmed.match(/^package=([A-Za-z0-9_.\-]+)/);
      if (pkgLine) {
        current = {
          packageName: pkgLine[1],
          tag: '',
          active: false,
          stateCode: 0,
          positionMs: 0,
          updatedAtMs: 0,
          speed: 1,
          trackName: '',
          artistName: '',
          albumName: '',
          durationMs: 0,
          artUri: '',
        };
      }
      continue;
    }

    if (/^package=([A-Za-z0-9_.\-]+)/.test(trimmed)) {
      current.packageName = trimmed.split('=')[1].trim();
      continue;
    }
    const activeMatch = trimmed.match(/^active=(true|false)/i);
    if (activeMatch) {
      current.active = activeMatch[1].toLowerCase() === 'true';
      continue;
    }
    const stateMatch = trimmed.match(/^state=PlaybackState\s*\{([^}]+)\}/i);
    if (stateMatch) {
      const sb = stateMatch[1];
      const pos = sb.match(/\bposition=(-?\d+)/i);
      const upd = sb.match(/\bupdated=(-?\d+)/i);
      const spd = sb.match(/\bspeed=(-?\d+(?:\.\d+)?)/i);
      current.stateCode = _parsePlaybackStateCode(sb);
      current.positionMs = pos ? Math.max(0, Number(pos[1]) || 0) : 0;
      current.updatedAtMs = upd ? Number(upd[1]) || 0 : 0;
      current.speed = spd ? Number(spd[1]) : 1;
      continue;
    }
    const metaDescMatch = trimmed.match(/^metadata:\s*size=\d+,\s*description=(.*)$/i);
    if (metaDescMatch) {
      const desc = metaDescMatch[1].trim();
      if (desc && desc !== 'null') {
        const parts = desc.split(',').map((p) => p.trim());
        current.trackName = parts[0] && parts[0] !== 'null' ? parts[0] : '';
        current.artistName = parts[1] && parts[1] !== 'null' ? parts[1] : '';
        current.albumName = parts[2] && parts[2] !== 'null' ? parts[2] : '';
      }
      continue;
    }
    const durMatch = trimmed.match(/(?:android\.media\.metadata\.DURATION|DURATION)\s*=\s*(\d+)/i);
    if (durMatch) {
      current.durationMs = Math.max(0, Number(durMatch[1]) || 0);
      continue;
    }
    const artMatch = trimmed.match(/(?:ALBUM_ART_URI|ART_URI|DISPLAY_ICON_URI)\s*=\s*(\S+)/i);
    if (artMatch) {
      const uri = artMatch[1].replace(/[,;}\]]+$/, '').trim();
      if (uri && uri !== 'null' && !current.artUri) {
        current.artUri = uri;
      }
      continue;
    }
    if (!current.albumName) {
      const albumKv = trimmed.match(/android\.media\.metadata\.ALBUM\s*=\s*(.+)$/i);
      if (albumKv && albumKv[1].trim() !== 'null') {
        current.albumName = albumKv[1].trim();
      }
    }
  }
  flush();

  if (!sessions.length) return null;

  const stateScore = (s) => {
    let score = 0;
    if (s.active) score += 100;
    if (s.trackName) score += 20;
    if (s.stateCode === 3) score += 50; // PLAYING
    else if (s.stateCode === 2) score += 30; // PAUSED
    else if (s.stateCode === 6) score += 25; // BUFFERING
    else if (s.stateCode === 8 || s.stateCode === 9 || s.stateCode === 10) score += 15;
    return score;
  };

  sessions.sort((a, b) => stateScore(b) - stateScore(a));
  const best = sessions[0];
  if (!best.trackName && !best.artistName && best.stateCode !== 3 && best.stateCode !== 2) {
    return null;
  }

  let estPositionMs = best.positionMs;
  if (best.stateCode === 3 && uptimeMs > 0 && best.updatedAtMs > 0 && uptimeMs >= best.updatedAtMs) {
    const rate = best.speed > 0 ? best.speed : 1;
    estPositionMs = Math.max(0, best.positionMs + Math.round((uptimeMs - best.updatedAtMs) * rate));
    if (best.durationMs > 0 && estPositionMs > best.durationMs) {
      estPositionMs = best.durationMs;
    }
  }

  return {
    hasTrack: Boolean(best.trackName || best.artistName),
    isPlaying: best.stateCode === 3,
    trackName: best.trackName,
    artistName: best.artistName,
    albumName: best.albumName,
    positionMs: estPositionMs,
    durationMs: best.durationMs,
    packageName: best.packageName,
    isFavorite: false,
    artUri: best.artUri,
    loopMode: null,
  };
}

function _buildDemoSvgCover(c1, c2, titleChar) {
  const ch = String(titleChar || '♪').replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="100%" stop-color="${c2}"/>
    </linearGradient>
    <radialGradient id="r" cx="35%" cy="30%" r="70%">
      <stop offset="0%" stop-color="rgba(255,255,255,0.28)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.18)"/>
    </radialGradient>
  </defs>
  <rect width="240" height="240" rx="28" fill="url(#g)"/>
  <rect width="240" height="240" rx="28" fill="url(#r)"/>
  <circle cx="120" cy="120" r="76" fill="rgba(12,14,20,0.26)" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>
  <circle cx="120" cy="120" r="54" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1"/>
  <circle cx="120" cy="120" r="24" fill="rgba(255,255,255,0.22)"/>
  <text x="120" y="130" text-anchor="middle" font-family="system-ui,Segoe UI,sans-serif" font-size="28" font-weight="700" fill="#fff">${ch}</text>
</svg>`;
  return Buffer.from(svg, 'utf8');
}

const DEMO_TRACKS = [
  {
    key: 'demo|starlight-drift|lin-yue',
    trackName: '星光漂流',
    artistName: '林月',
    albumName: 'Origin 夜间漫游',
    packageName: 'com.netease.cloudmusic',
    durationMs: 214000,
    isFavorite: true,
    coverBuffer: _buildDemoSvgCover('#2563eb', '#7c3aed', '星'),
    lrc: [
      '[00:00.00]星光漂流 - 林月',
      '[00:06.50]晚风穿过窗边的微光',
      '[00:13.20]耳机里响起熟悉的节奏',
      '[00:20.40]城市灯火缓缓向后流动',
      '[00:27.80]把这一刻留在指尖与屏幕之间',
      '[00:35.00]无需言语也能听懂彼此的频率',
      '[00:42.60]跨屏星光落在桌面安静闪烁',
      '[00:50.20]让思绪随旋律慢慢漂浮',
      '[00:58.00]每一帧画面都像夏夜的梦',
      '[01:06.00]副歌响起时世界轻轻晃动',
      '[01:14.20]时间放慢脚步只剩心跳共鸣',
    ].join('\n'),
  },
  {
    key: 'demo|cloud-sea|qiao-mu',
    trackName: '云海信笺',
    artistName: '乔木',
    albumName: '清晨备忘录',
    packageName: 'com.tencent.qqmusic',
    durationMs: 196000,
    isFavorite: false,
    coverBuffer: _buildDemoSvgCover('#0d9488', '#2563eb', '云'),
    lrc: [
      '[00:00.00]云海信笺 - 乔木',
      '[00:07.00]晨雾漫过山顶的石阶',
      '[00:14.50]一封信折成白色纸飞机',
      '[00:22.00]寄往远处亮着灯的小镇',
      '[00:30.20]微风捎回昨夜未完的旋律',
      '[00:38.50]云层缝隙洒下透明的金色',
      '[00:46.80]我们把约定写进清爽的晴空',
    ].join('\n'),
  },
  {
    key: 'demo|neon-echo|he-shan',
    trackName: '霓虹回声',
    artistName: '何山',
    albumName: 'Late Night Signal',
    packageName: 'com.android.bbkmusic',
    durationMs: 228000,
    isFavorite: true,
    coverBuffer: _buildDemoSvgCover('#db2777', '#ea580c', '霓'),
    lrc: [
      '[00:00.00]霓虹回声 - 何山',
      '[00:06.00]雨滴敲打玻璃反射着街灯',
      '[00:13.80]低音在耳廓边轻轻震荡',
      '[00:21.20]倒影把时间剪成彩色胶片',
      '[00:29.50]跟着鼓点穿过安静的午夜',
      '[00:37.60]直到天边泛起第一缕浅蓝',
    ].join('\n'),
  },
];

function _emptyState({ demoMode = false, serial = '', source = 'none', error = '' } = {}) {
  return {
    available: false,
    hasTrack: false,
    isPlaying: false,
    trackName: '',
    artistName: '',
    albumName: '',
    positionMs: 0,
    durationMs: 0,
    packageName: '',
    appName: '',
    isFavorite: false,
    loopMode: null,
    loopModeLabel: '',
    trackKey: '',
    coverUrl: '',
    hasCover: false,
    appIconUrl: '',
    lyrics: [],
    hasLyrics: false,
    hasWordLyrics: false,
    lyricsSource: '',
    source, // 'appfunctions' | 'media_session' | 'demo' | 'none'
    serial,
    selectedSerial: 'auto',
    deviceName: '',
    devices: [],
    demoMode: Boolean(demoMode),
    capabilities: {
      playPause: false,
      skip: false,
      favorite: false,
      seek: false,
      lyrics: false,
      loopMode: false,
    },
    updatedAt: Date.now(),
    error,
  };
}

function isReverseAudioReceiverTrack(parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  const title = String(parsed.trackName || '').trim();
  const artist = String(parsed.artistName || '').trim();
  const album = String(parsed.albumName || '').trim();
  if (/audio-client\.html/i.test(title) || /audio-client\.html/i.test(album)) return true;
  if (title === '电脑音频实时串流' || title === '反向音频流') return true;
  if (artist === 'vivo 轻连' && /音频|串流/.test(`${title} ${album}`)) return true;
  return false;
}

class AdbMusicMonitor extends EventEmitter {
  constructor({
    adbManager = null,
    getTargetSerial = () => '',
    getTargetSerials = null,
    getDeviceOptions = null,
    isDemoMode = () => false,
    preferPcMusic = null,
    getLyricsProvider = null,
    pcMusicProvider = null,
    enablePcMusic = false,
    fetchImpl = null,
    execFileImpl = null,
    pollPlayingMs = 2500,
    pollIdleMs = 5000,
    onLog = null,
  } = {}) {
    super();
    this.adbManager = adbManager;
    this.getTargetSerial = getTargetSerial;
    this.getTargetSerials = typeof getTargetSerials === 'function' ? getTargetSerials : null;
    this.getDeviceOptions = typeof getDeviceOptions === 'function' ? getDeviceOptions : null;
    this.isDemoMode = isDemoMode;
    this.preferPcMusic = typeof preferPcMusic === 'function' ? preferPcMusic : null;
    this.getLyricsProvider = typeof getLyricsProvider === 'function' ? getLyricsProvider : () => 'auto';
    this.fetchImpl = fetchImpl;
    this.execFileImpl = execFileImpl;
    this.pollPlayingMs = Math.max(500, Number(pollPlayingMs) || 2500);
    this.pollIdleMs = Math.max(1000, Number(pollIdleMs) || 5000);
    this.onLog = typeof onLog === 'function' ? onLog : null;
    this.pcMusicProvider = pcMusicProvider || (enablePcMusic && process.platform === 'win32'
      ? new WindowsPcMusicProvider({ onLog: this.onLog })
      : null);

    this._running = false;
    this._pollTimer = null;
    this._confirmTimer = null;
    this._confirmTimer2 = null;
    this._busy = false;
    this._demoModeOverride = null;

    this._afSupportBySerial = new Map(); // serial -> { supported: boolean, checkedAt: number }
    this._preferKeyeventBySerial = new Set(); // serials where cmd media_session dispatch returned fake success
    this._lyricsCache = new Map(); // trackKey -> { lines: Array, fetchedAt: number }
    this._coverCache = new Map(); // trackKey -> { buffer: Buffer, contentType: string, at: number }
    this._appIconCache = new Map(); // packageName -> { buffer: Buffer, contentType: string, at: number }
    this._appIconNegCache = new Map(); // packageName -> failedAtMs
    this._appIconInflight = new Set(); // packageName
    this._enrichCache = new Map(); // trackKey -> { albumName, durationMs, lyrics, lyricsSource, at }
    this._enrichNegCache = new Map(); // trackKey -> failedAtMs
    this._lyricsNegCache = new Map(); // trackKey -> failedAtMs
    this._enrichInflight = new Map(); // trackKey -> generation
    this._lyricsGeneration = 0;
    this._loopModeByApp = new Map(); // `${serial}|${packageName}` -> 1|2|3
    this._selectedSerial = 'auto'; // 'auto' or specific ADB serial
    this._lastMediaSessionMeta = { trackKey: '', albumName: '', artUri: '', durationMs: 0, fetchedAt: 0 };

    // Demo playback state
    this._demoIdx = 0;
    this._demoPlaying = true;
    this._demoPositionMs = 13200;
    this._demoLastTickMs = Date.now();
    this._demoLoopMode = 1;
    this._demoFavorites = new Map(DEMO_TRACKS.map((t) => [t.key, Boolean(t.isFavorite)]));
    this._demoParsedLyrics = new Map(DEMO_TRACKS.map((t) => [t.key, parseLrcLyrics(t.lrc)]));

    this._state = _emptyState();
  }

  _log(level, message) {
    if (this.onLog) this.onLog(level, message);
  }

  _effectiveDemoMode() {
    if (typeof this._demoModeOverride === 'boolean') return this._demoModeOverride;
    try {
      return Boolean(this.isDemoMode());
    } catch (_) {
      return false;
    }
  }

  _hasPcProvider() {
    if (!this.pcMusicProvider || typeof this.pcMusicProvider.poll !== 'function') return false;
    if (typeof this.pcMusicProvider.isSupported === 'function') {
      try {
        return Boolean(this.pcMusicProvider.isSupported());
      } catch (_) {
        return false;
      }
    }
    return true;
  }

  _getCandidateSerials() {
    const raw = [];
    if (this.getTargetSerials) {
      try {
        const list = this.getTargetSerials();
        if (Array.isArray(list)) {
          for (const s of list) {
            const clean = String(s || '').trim();
            if (clean && !raw.includes(clean)) raw.push(clean);
          }
        }
      } catch (_) {}
    } else {
      try {
        const single = String(this.getTargetSerial() || '').trim();
        if (single) raw.push(single);
      } catch (_) {}
    }
    if (this._hasPcProvider() && !raw.includes(PC_LOCAL_SERIAL)) {
      raw.push(PC_LOCAL_SERIAL);
    }
    return raw;
  }

  _getDeviceOptions() {
    if (this._effectiveDemoMode()) {
      return [{ serial: 'demo-phone', label: '演示手机', deviceType: 'phone' }];
    }
    let out = [];
    if (this.getDeviceOptions) {
      try {
        const list = this.getDeviceOptions();
        if (Array.isArray(list)) {
          out = list
            .filter((d) => d && d.serial)
            .map((d) => ({
              serial: String(d.serial).trim(),
              label: String(d.label || d.serial).trim(),
              deviceType: String(d.deviceType || 'phone'),
            }));
        }
      } catch (_) {}
    } else {
      out = this._getCandidateSerials()
        .filter((s) => s !== PC_LOCAL_SERIAL)
        .map((serial) => ({
          serial,
          label: serial,
          deviceType: 'phone',
        }));
    }
    if (this._hasPcProvider() && !out.some((d) => d.serial === PC_LOCAL_SERIAL)) {
      out.push({ serial: PC_LOCAL_SERIAL, label: '本机电脑 (Windows)', deviceType: 'pc' });
    }
    return out;
  }

  _resolveDeviceLabel(serial) {
    const s = String(serial || '').trim();
    if (!s) return '';
    const hit = this._getDeviceOptions().find((d) => d.serial === s);
    return hit ? hit.label : s;
  }

  async setSelectedSerial(serial) {
    const next = String(serial || 'auto').trim() || 'auto';
    this._selectedSerial = next;
    if (this._effectiveDemoMode()) {
      const st = this._buildDemoState();
      this._state = st;
      this.emit('update', this._cloneState(st));
      return this._cloneState(st);
    }
    return this.pollOnce({ force: false });
  }

  _getCurrentSerial() {
    const list = this._getCandidateSerials();
    if (!list.length) return '';
    if (this._selectedSerial !== 'auto') {
      return list.includes(this._selectedSerial) ? this._selectedSerial : '';
    }
    if (this._state.serial && this._state.hasTrack && list.includes(this._state.serial)) {
      return this._state.serial;
    }
    return list[0];
  }

  _cloneState(st = this._state) {
    const devices = this._getDeviceOptions();
    const serial = st && st.serial ? st.serial : '';
    const deviceName = st && st.demoMode
      ? '演示手机'
      : serial
        ? (devices.find((d) => d.serial === serial)?.label || st.deviceName || serial)
        : '';
    return {
      ...st,
      selectedSerial: this._selectedSerial || 'auto',
      deviceName,
      devices,
      capabilities: { ...(st.capabilities || {}) },
      lyrics: Array.isArray(st.lyrics) ? st.lyrics : [],
    };
  }

  _setState(next) {
    const prevSig = this._stateSig(this._state);
    this._state = next;
    const nextSig = this._stateSig(next);
    if (prevSig !== nextSig) {
      this.emit('update', this._cloneState(next));
    }
    return this._cloneState(next);
  }

  _stateSig(st) {
    if (!st) return '';
    return JSON.stringify({
      a: st.available,
      h: st.hasTrack,
      p: st.isPlaying,
      t: st.trackName,
      ar: st.artistName,
      al: st.albumName,
      pos: Math.floor((st.positionMs || 0) / 1000),
      dur: st.durationMs,
      pkg: st.packageName,
      fav: st.isFavorite,
      lm: st.loopMode,
      cu: st.coverUrl,
      hc: st.hasCover,
      ai: st.appIconUrl || '',
      lc: Array.isArray(st.lyrics) ? st.lyrics.length : 0,
      hwl: Boolean(st.hasWordLyrics),
      ls: st.lyricsSource || '',
      src: st.source,
      ser: st.serial,
      sel: st.selectedSerial || this._selectedSerial || 'auto',
      dc: Array.isArray(st.devices) ? st.devices.map((d) => `${d.serial}:${d.label}`).join(',') : '',
      dm: st.demoMode,
      cap: st.capabilities,
      err: st.error,
    });
  }

  _advanceDemoPosition() {
    const now = Date.now();
    const dt = Math.max(0, now - this._demoLastTickMs);
    this._demoLastTickMs = now;
    if (!this._demoPlaying) return;
    const track = DEMO_TRACKS[this._demoIdx];
    this._demoPositionMs += dt;
    if (this._demoPositionMs >= track.durationMs) {
      if (this._demoLoopMode === 2) {
        this._demoPositionMs = 0;
      } else {
        this._demoIdx = (this._demoIdx + 1) % DEMO_TRACKS.length;
        this._demoPositionMs = 0;
      }
    }
  }

  _buildDemoState() {
    this._advanceDemoPosition();
    const track = DEMO_TRACKS[this._demoIdx];
    const lyrics = this._demoParsedLyrics.get(track.key) || [];
    return {
      available: true,
      hasTrack: true,
      isPlaying: this._demoPlaying,
      trackName: track.trackName,
      artistName: track.artistName,
      albumName: track.albumName,
      positionMs: Math.round(this._demoPositionMs),
      durationMs: track.durationMs,
      packageName: track.packageName,
      appName: resolveAppDisplayName(track.packageName),
      isFavorite: Boolean(this._demoFavorites.get(track.key)),
      loopMode: this._demoLoopMode,
      loopModeLabel: LOOP_MODE_LABELS[this._demoLoopMode] || '列表循环',
      trackKey: track.key,
      coverUrl: `/api/adb/music/cover?key=${encodeURIComponent(track.key)}`,
      hasCover: true,
      appIconUrl: `/api/adb/music/app-icon?pkg=${encodeURIComponent(track.packageName)}`,
      lyrics,
      hasLyrics: lyrics.length > 0,
      hasWordLyrics: false,
      lyricsSource: 'demo',
      source: 'demo',
      serial: 'demo-phone',
      selectedSerial: this._selectedSerial || 'auto',
      deviceName: '演示手机',
      devices: [{ serial: 'demo-phone', label: '演示手机', deviceType: 'phone' }],
      demoMode: true,
      capabilities: {
        playPause: true,
        skip: true,
        favorite: true,
        seek: true,
        lyrics: true,
        loopMode: true,
      },
      updatedAt: Date.now(),
      error: '',
    };
  }

  getState() {
    if (this._effectiveDemoMode()) {
      return this._cloneState(this._buildDemoState());
    }
    return this._cloneState(this._state);
  }

  getCover(key = '') {
    const k = String(key || '').trim();
    if (!k) return null;
    const demo = DEMO_TRACKS.find((t) => t.key === k);
    if (demo) {
      return { buffer: demo.coverBuffer, contentType: 'image/svg+xml; charset=utf-8' };
    }
    const cached = this._coverCache.get(k);
    if (!cached) return null;
    return { buffer: cached.buffer, contentType: cached.contentType };
  }

  getAppIcon(pkg = '') {
    const p = String(pkg || '').trim();
    if (!p) return null;
    if (this._effectiveDemoMode()) {
      return { buffer: DEMO_APP_ICON_BUFFER, contentType: 'image/svg+xml; charset=utf-8' };
    }
    const cached = this._appIconCache.get(p);
    if (!cached) return null;
    return { buffer: cached.buffer, contentType: cached.contentType };
  }

  _putAppIconCache(pkg, buffer, contentType) {
    if (!pkg || !Buffer.isBuffer(buffer) || buffer.length === 0) return;
    if (this._appIconCache.has(pkg)) this._appIconCache.delete(pkg);
    this._appIconCache.set(pkg, { buffer, contentType, at: Date.now() });
    while (this._appIconCache.size > APP_ICON_CACHE_MAX) {
      const oldest = this._appIconCache.keys().next().value;
      if (oldest === undefined) break;
      this._appIconCache.delete(oldest);
    }
  }

  async _resolveAppIconAsync(serial, pkg) {
    const packageName = String(pkg || '').trim();
    if (!serial || !packageName || !/^[A-Za-z0-9_.]+$/.test(packageName) || this._effectiveDemoMode()) return;
    if (this._appIconCache.has(packageName) || this._appIconInflight.has(packageName)) return;
    const negAt = this._appIconNegCache.get(packageName);
    if (negAt && Date.now() - negAt < APP_ICON_NEG_TTL_MS) return;
    if (!this.adbManager || typeof this.adbManager.runAdb !== 'function') return;

    this._appIconInflight.add(packageName);
    try {
      const { stdout: pmOut } = await this.adbManager.runAdb(['-s', serial, 'shell', `pm path ${packageName}`], 4000);
      const firstLine = String(pmOut || '').split(/\r?\n/).find((l) => l.trim().startsWith('package:'));
      if (!firstLine) {
        this._appIconNegCache.set(packageName, Date.now());
        return;
      }
      const apkPath = firstLine.trim().replace(/^package:/, '').trim();
      if (!apkPath || !apkPath.startsWith('/')) {
        this._appIconNegCache.set(packageName, Date.now());
        return;
      }

      const quotedApk = _shellSingleQuote(apkPath);
      const { stdout: listOut } = await this.adbManager.runAdb(
        ['-s', serial, 'shell', `zipinfo -1 ${quotedApk} 2>/dev/null || unzip -l ${quotedApk} 2>/dev/null`],
        5000
      );
      const bestEntry = pickBestApkIconEntry(listOut);
      if (!bestEntry || !/^res\/[A-Za-z0-9_./-]+\.(?:png|webp)$/i.test(bestEntry) || bestEntry.includes('..')) {
        this._appIconNegCache.set(packageName, Date.now());
        return;
      }

      const adbPath = this.adbManager.adbPath || 'adb';
      const execFn = this.execFileImpl || execFile;
      const safeApkArg = /^[A-Za-z0-9_./+~=-]+$/.test(apkPath) ? apkPath : quotedApk;
      const iconResult = await new Promise((resolve) => {
        execFn(
          adbPath,
          ['-s', serial, 'exec-out', 'unzip', '-p', safeApkArg, bestEntry],
          { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024, timeout: 4500, windowsHide: true },
          (err, stdout) => {
            if (err || !Buffer.isBuffer(stdout) || stdout.length < 16 || stdout.length > COVER_MAX_BYTES) {
              resolve(null);
              return;
            }
            const mime = _detectImageMime(stdout);
            if (!mime) {
              resolve(null);
              return;
            }
            resolve({ buffer: stdout, contentType: mime });
          }
        );
      });

      if (iconResult) {
        this._appIconNegCache.delete(packageName);
        this._putAppIconCache(packageName, iconResult.buffer, iconResult.contentType);
        if (this._state.packageName === packageName) {
          this._setState({
            ...this._state,
            appIconUrl: `/api/adb/music/app-icon?pkg=${encodeURIComponent(packageName)}`,
            updatedAt: Date.now(),
          });
        }
      } else {
        this._appIconNegCache.set(packageName, Date.now());
      }
    } catch (_) {
      this._appIconNegCache.set(packageName, Date.now());
    } finally {
      this._appIconInflight.delete(packageName);
    }
  }

  _putCoverCache(key, buffer, contentType) {
    if (!key || !Buffer.isBuffer(buffer) || buffer.length === 0) return;
    if (this._coverCache.has(key)) this._coverCache.delete(key);
    this._coverCache.set(key, { buffer, contentType, at: Date.now() });
    while (this._coverCache.size > COVER_CACHE_MAX) {
      const oldest = this._coverCache.keys().next().value;
      if (oldest === undefined) break;
      this._coverCache.delete(oldest);
    }
  }

  _putEnrichCache(key, patch) {
    if (!key || !patch || typeof patch !== 'object') return;
    const prev = this._enrichCache.get(key) || {};
    const merged = { ...prev, ...patch, at: Date.now() };
    if (this._enrichCache.has(key)) this._enrichCache.delete(key);
    this._enrichCache.set(key, merged);
    while (this._enrichCache.size > ENRICH_CACHE_MAX) {
      const oldest = this._enrichCache.keys().next().value;
      if (oldest === undefined) break;
      this._enrichCache.delete(oldest);
    }
    return merged;
  }

  setDemoMode(enabled) {
    const next = Boolean(enabled);
    const changed = this._demoModeOverride !== next;
    this._demoModeOverride = next;
    if (next) {
      this._clearPollTimer();
      this._demoLastTickMs = Date.now();
      const st = this._buildDemoState();
      this._state = st;
      this.emit('update', this._cloneState(st));
    } else if (changed) {
      this._state = _emptyState({ demoMode: false, serial: this._getCurrentSerial() });
      this.emit('update', this._cloneState(this._state));
      if (this._running) {
        this.refresh().catch(() => {});
      }
    }
  }

  start() {
    if (this._running) return;
    this._running = true;
    if (this._effectiveDemoMode()) {
      const st = this._buildDemoState();
      this._state = st;
      this.emit('update', this._cloneState(st));
      return;
    }
    this._scheduleNext(300);
  }

  stop() {
    this._running = false;
    this._clearPollTimer();
    if (this._confirmTimer) {
      clearTimeout(this._confirmTimer);
      this._confirmTimer = null;
    }
    if (this._confirmTimer2) {
      clearTimeout(this._confirmTimer2);
      this._confirmTimer2 = null;
    }
    if (this.pcMusicProvider && typeof this.pcMusicProvider.stop === 'function') {
      try {
        this.pcMusicProvider.stop();
      } catch (_) {}
    }
  }

  notifyDevicesChanged() {
    if (this._effectiveDemoMode()) return;
    const list = this._getCandidateSerials();
    if (!list.length) {
      this._clearPollTimer();
      if (this._state.hasTrack || this._state.available || this._state.serial) {
        this._setState(_emptyState({ demoMode: false, serial: '' }));
      }
      return;
    }
    if (this._running) {
      this._scheduleNext(150);
    }
  }

  _clearPollTimer() {
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
  }

  _scheduleNext(delayMs) {
    this._clearPollTimer();
    if (!this._running || this._effectiveDemoMode()) return;
    if (!this._getCandidateSerials().length) return;
    const delay =
      typeof delayMs === 'number'
        ? Math.max(80, delayMs)
        : this._state.isPlaying
          ? this.pollPlayingMs
          : this.pollIdleMs;
    this._pollTimer = setTimeout(async () => {
      this._pollTimer = null;
      if (!this._running || this._effectiveDemoMode()) return;
      await this.pollOnce({ force: false });
      this._scheduleNext();
    }, delay);
    if (typeof this._pollTimer.unref === 'function') this._pollTimer.unref();
  }

  async _execAppFunction(serial, fnName, paramsObj = {}) {
    if (!this.adbManager || typeof this.adbManager.runAdb !== 'function') {
      return { ok: false, unsupported: true, error: 'ADB 不可用' };
    }
    const fnId = `${MEDIA_CONTROL_PREFIX}${fnName}`;
    const jsonParams = JSON.stringify(paramsObj || {});
    const shellCmd =
      `cmd app_function execute-app-function --package ${APP_FUNCTION_PKG} ` +
      `--function ${_shellSingleQuote(fnId)} --parameters ${_shellSingleQuote(jsonParams)}`;
    try {
      const { stdout, stderr } = await this.adbManager.runAdb(['-s', serial, 'shell', shellCmd], 5000);
      const combined = String(stdout || '').trim() || String(stderr || '').trim();
      return parseAppFunctionOutput(combined);
    } catch (err) {
      const out = `${(err && err.stdout) || ''}\n${(err && err.stderr) || ''}`.trim();
      if (out) {
        const parsed = parseAppFunctionOutput(out);
        if (parsed.unsupported) return parsed;
        return { ...parsed, ok: false, error: parsed.error || err.message };
      }
      return { ok: false, unsupported: false, error: err && err.message ? err.message : 'AppFunction 调用失败' };
    }
  }

  async _execContentRead(serial, uri) {
    const u = String(uri || '').trim();
    if (!u || !/^content:\/\//i.test(u) || /[\s"'`$&|;<>()\\\r\n\0]/.test(u)) return null;
    const adbPath = (this.adbManager && this.adbManager.adbPath) || 'adb';
    const execFn = this.execFileImpl || execFile;
    return new Promise((resolve) => {
      execFn(
        adbPath,
        ['-s', serial, 'exec-out', 'content', 'read', '--uri', _shellSingleQuote(u)],
        { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, timeout: 4000, windowsHide: true },
        (err, stdout) => {
          if (err || !Buffer.isBuffer(stdout) || stdout.length < 16 || stdout.length > COVER_MAX_BYTES) {
            resolve(null);
            return;
          }
          const mime = _detectImageMime(stdout);
          if (!mime) {
            resolve(null);
            return;
          }
          resolve({ buffer: stdout, contentType: mime });
        }
      );
    });
  }

  _getAfSupport(serial) {
    const entry = this._afSupportBySerial.get(serial);
    if (!entry) return null;
    if (!entry.supported && Date.now() - entry.checkedAt > UNSUPPORTED_TTL_MS) {
      this._afSupportBySerial.delete(serial);
      return null;
    }
    return entry.supported;
  }

  _setAfSupport(serial, supported) {
    this._afSupportBySerial.set(serial, { supported: Boolean(supported), checkedAt: Date.now() });
  }

  async _fetchLyricsFromDevice(serial, trackKey, { force = false } = {}) {
    if (!trackKey) return { lines: [], songId: '', sourcePkg: '' };
    if (!force && this._lyricsCache.has(trackKey)) {
      return this._lyricsCache.get(trackKey);
    }
    const res = await this._execAppFunction(serial, 'getLyrics', {});
    const parsed = res && res.ok && res.data ? parseDeviceLyricsPayload(res.data) : { lines: [], songId: '', sourcePkg: '' };
    const entry = {
      lines: parsed.lines,
      songId: parsed.songId || '',
      sourcePkg: parsed.sourcePkg || '',
      fetchedAt: Date.now(),
    };
    this._lyricsCache.set(trackKey, entry);
    if (this._lyricsCache.size > 30) {
      const oldest = this._lyricsCache.keys().next().value;
      if (oldest !== undefined) this._lyricsCache.delete(oldest);
    }
    return entry;
  }

  _getFetcher() {
    if (this.fetchImpl) return this.fetchImpl;
    if (typeof global.fetch === 'function') return global.fetch.bind(global);
    return null;
  }

  async _fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
    const fetcher = this._getFetcher();
    if (!fetcher) return null;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const opts = ctrl ? { ...options, signal: ctrl.signal } : options;
      return await fetcher(url, opts);
    } catch (_) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async _fetchUrlBuffer(url, timeoutMs = 4500, headers = {}) {
    const resp = await this._fetchWithTimeout(url, { headers }, timeoutMs);
    if (!resp || !resp.ok) return null;
    const ct = String((resp.headers && resp.headers.get && resp.headers.get('content-type')) || '').toLowerCase();
    if (ct && !ct.startsWith('image/')) return null;
    try {
      const ab = await resp.arrayBuffer();
      const buf = Buffer.from(ab);
      if (buf.length < 16 || buf.length > COVER_MAX_BYTES) return null;
      const contentType = ct || _detectImageMime(buf) || 'image/jpeg';
      return { buffer: buf, contentType };
    } catch (_) {
      return null;
    }
  }

  _getLyricsProvider() {
    try {
      const raw = String(this.getLyricsProvider() || 'auto').trim().toLowerCase();
      return VALID_LYRICS_PROVIDERS.has(raw) ? raw : 'auto';
    } catch (_) {
      return 'auto';
    }
  }

  invalidateLyricsCacheAndRefresh() {
    this._lyricsGeneration += 1;
    for (const [k, v] of this._enrichCache.entries()) {
      if (!v || typeof v !== 'object') continue;
      this._enrichCache.set(k, {
        ...v,
        lyrics: [],
        lyricsSource: '',
      });
    }
    this._enrichNegCache.clear();
    this._lyricsNegCache.clear();
    const st = this._state;
    if (st && st.hasTrack && !this._effectiveDemoMode() && st.lyricsSource !== 'appfunctions') {
      const cachedDev = this._lyricsCache.get(st.trackKey) || {};
      this._setState({
        ...st,
        lyrics: [],
        hasLyrics: false,
        hasWordLyrics: false,
        lyricsSource: '',
        updatedAt: Date.now(),
      });
      this._resolveOnlineEnrichment(
        st.serial,
        st.trackKey,
        st.trackName,
        st.artistName,
        '',
        st.durationMs || 0,
        true,
        cachedDev.songId || '',
        cachedDev.sourcePkg || st.packageName || '',
        st.albumName || ''
      ).catch(() => {});
    }
  }

  async _lookupNeteaseSong(trackName, artistName, targetDurationMs = 0, targetAlbumName = '') {
    const cleanTitle = _cleanSearchTitle(trackName);
    const primaryArtist = splitArtistTokens(artistName)[0] || '';
    const queries = [];
    const pushQ = (q) => {
      const trimmed = String(q || '').trim();
      if (trimmed && !queries.includes(trimmed)) queries.push(trimmed);
    };
    if (cleanTitle && primaryArtist) pushQ(`${cleanTitle} ${primaryArtist}`);
    pushQ(`${cleanTitle} ${artistName || ''}`);
    pushQ(`${trackName} ${artistName || ''}`);
    pushQ(cleanTitle);

    const pickBest = (rawSongs) => {
      let best = null;
      let bestScore = -100;
      for (const s of rawSongs) {
        if (!s || !s.id) continue;
        const artistArr = Array.isArray(s.ar) ? s.ar : (Array.isArray(s.artists) ? s.artists : []);
        const sArtists = artistArr.map((a) => String((a && a.name) || '')).filter(Boolean).join(' / ');
        const sAlbumObj = s.al || s.album || {};
        const sDur = Number(s.dt || s.duration || 0);
        const score = scoreTrackCandidate({
          targetTitle: trackName,
          targetArtist: artistName,
          targetAlbum: targetAlbumName,
          targetDurationMs,
          candTitle: s.name || '',
          candArtist: sArtists,
          candAlbum: sAlbumObj.name || '',
          candDurationMs: sDur,
        });
        if (score > bestScore) {
          bestScore = score;
          best = {
            id: s.id,
            name: s.name,
            album: { name: String(sAlbumObj.name || ''), picUrl: String(sAlbumObj.picUrl || '') },
            duration: sDur,
          };
        }
      }
      return bestScore >= 8 ? best : null;
    };

    for (const term of queries) {
      // Primary: POST /api/cloudsearch/pc (GET /api/search/get/web now returns code=405 on live NetEase)
      const pcResp = await this._fetchWithTimeout(
        'https://music.163.com/api/cloudsearch/pc',
        {
          method: 'POST',
          headers: { ...NETEASE_HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `s=${encodeURIComponent(term)}&type=1&limit=8`,
        },
        4500
      );
      if (pcResp && pcResp.ok) {
        try {
          const pcJson = await pcResp.json();
          const pcSongs = Array.isArray(pcJson && pcJson.result && pcJson.result.songs) ? pcJson.result.songs : [];
          if (pcSongs.length > 0) {
            const hit = pickBest(pcSongs);
            if (hit) return hit;
          }
        } catch (_) {}
      }

      // Fallback: legacy search/get/web (keeps compatibility with mocked tests / alternate mirrors)
      const url = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(term)}&type=1&limit=8`;
      const resp = await this._fetchWithTimeout(url, { headers: NETEASE_HEADERS }, 4500);
      if (!resp || !resp.ok) continue;
      let json = null;
      try { json = await resp.json(); } catch (_) { continue; }
      const songs = Array.isArray(json && json.result && json.result.songs) ? json.result.songs : [];
      if (!songs.length) continue;
      const hit = pickBest(songs);
      if (hit) return hit;
    }
    return null;
  }

  async _fetchKugouLyrics(trackName, artistName, targetDurationMs = 0, targetAlbumName = '') {
    const cleanTitle = _cleanSearchTitle(trackName);
    const primaryArtist = splitArtistTokens(artistName)[0] || '';
    const queries = [];
    const pushQ = (q) => {
      const t = String(q || '').trim();
      if (t && !queries.includes(t)) queries.push(t);
    };
    if (cleanTitle && primaryArtist) pushQ(`${cleanTitle} ${primaryArtist}`);
    pushQ(cleanTitle);

    let bestSong = null;
    for (const term of queries) {
      const url = `https://mobileservice.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(term)}&page=1&pagesize=8`;
      const resp = await this._fetchWithTimeout(url, { headers: { 'User-Agent': NETEASE_HEADERS['User-Agent'] } }, 4500);
      if (!resp || !resp.ok) continue;
      let json = null;
      try { json = await resp.json(); } catch (_) { continue; }
      const list = Array.isArray(json && json.data && json.data.info) ? json.data.info : [];
      let bestScore = -100;
      for (const s of list) {
        if (!s || !s.hash) continue;
        const sc = scoreTrackCandidate({
          targetTitle: trackName,
          targetArtist: artistName,
          targetAlbum: targetAlbumName,
          targetDurationMs,
          candTitle: s.songname || '',
          candArtist: s.singername || '',
          candAlbum: s.album_name || '',
          candDurationMs: (Number(s.duration) || 0) * 1000,
        });
        if (sc > bestScore) {
          bestScore = sc;
          bestSong = sc >= 8 ? s : bestSong;
        }
      }
      if (bestSong) break;
    }
    if (!bestSong) return null;

    const durMs = Math.max(0, Math.round((Number(bestSong.duration) || 0) * 1000 || Number(targetDurationMs) || 0));
    const searchUrl = `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${encodeURIComponent(`${bestSong.singername || ''}-${bestSong.songname || ''}`)}&duration=${durMs}&hash=${encodeURIComponent(bestSong.hash)}`;
    const cResp = await this._fetchWithTimeout(searchUrl, { headers: { 'User-Agent': NETEASE_HEADERS['User-Agent'] } }, 4500);
    if (!cResp || !cResp.ok) return null;
    let cJson = null;
    try { cJson = await cResp.json(); } catch (_) { return null; }
    const candidates = Array.isArray(cJson && cJson.candidates) ? cJson.candidates : [];
    if (!candidates.length) return null;

    let cand = candidates[0];
    if (targetDurationMs > 0) {
      let minDiff = Infinity;
      for (const c of candidates) {
        if (!c || !c.id || !c.accesskey) continue;
        const diff = Math.abs((Number(c.duration) || 0) - targetDurationMs);
        if (diff < minDiff) {
          minDiff = diff;
          cand = c;
        }
      }
    }
    if (!cand || !cand.id || !cand.accesskey) return null;

    // Prefer KRC (word-by-word + bilingual translation)
    try {
      const krcUrl = `https://krcs.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(String(cand.id))}&accesskey=${encodeURIComponent(String(cand.accesskey))}&fmt=krc&charset=utf8`;
      const dResp = await this._fetchWithTimeout(krcUrl, { headers: { 'User-Agent': NETEASE_HEADERS['User-Agent'] } }, 4500);
      if (dResp && dResp.ok) {
        const dJson = await dResp.json();
        if (dJson && dJson.content) {
          const decoded = decryptKrcBuffer(Buffer.from(String(dJson.content), 'base64'));
          const krcLines = parseKrcLyrics(decoded);
          if (krcLines.length > 0) {
            return { lyrics: krcLines, lyricsSource: 'kugou_krc' };
          }
        }
      }
    } catch (_) {}

    // Fallback to plain LRC
    try {
      const lrcUrl = `https://krcs.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(String(cand.id))}&accesskey=${encodeURIComponent(String(cand.accesskey))}&fmt=lrc&charset=utf8`;
      const lResp = await this._fetchWithTimeout(lrcUrl, { headers: { 'User-Agent': NETEASE_HEADERS['User-Agent'] } }, 4500);
      if (lResp && lResp.ok) {
        const lJson = await lResp.json();
        if (lJson && lJson.content) {
          const lrcText = Buffer.from(String(lJson.content), 'base64').toString('utf8');
          const lrcLines = parseLrcLyrics(lrcText);
          if (lrcLines.length > 0) {
            return { lyrics: lrcLines, lyricsSource: 'kugou' };
          }
        }
      }
    } catch (_) {}
    return null;
  }

  async _fetchQqMusicLyrics(trackName, artistName, targetDurationMs = 0, targetAlbumName = '') {
    const cleanTitle = _cleanSearchTitle(trackName);
    const primaryArtist = splitArtistTokens(artistName)[0] || '';
    const queries = [];
    const pushQ = (q) => {
      const t = String(q || '').trim();
      if (t && !queries.includes(t)) queries.push(t);
    };
    if (cleanTitle && primaryArtist) pushQ(`${cleanTitle} ${primaryArtist}`);
    pushQ(cleanTitle);
    pushQ(trackName);

    const qqHeaders = {
      'User-Agent': NETEASE_HEADERS['User-Agent'],
      Referer: 'https://y.qq.com/',
    };

    let bestMid = '';
    for (const term of queries) {
      const url = `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?is_xml=0&key=${encodeURIComponent(term)}&g_tk=5381&format=json&inCharset=utf8&outCharset=utf-8`;
      const resp = await this._fetchWithTimeout(url, { headers: qqHeaders }, 4500);
      if (!resp || !resp.ok) continue;
      let json = null;
      try { json = await resp.json(); } catch (_) { continue; }
      const list = Array.isArray(json && json.data && json.data.song && json.data.song.itemlist)
        ? json.data.song.itemlist
        : [];
      let bestScore = -100;
      for (const s of list) {
        if (!s || !s.mid) continue;
        const sc = scoreTrackCandidate({
          targetTitle: trackName,
          targetArtist: artistName,
          targetAlbum: targetAlbumName,
          targetDurationMs,
          candTitle: s.name || '',
          candArtist: s.singer || '',
          candAlbum: s.album || '',
          candDurationMs: 0,
        });
        if (sc > bestScore) {
          bestScore = sc;
          bestMid = sc >= 8 ? String(s.mid) : bestMid;
        }
      }
      if (bestMid) break;
    }
    if (!bestMid) return null;

    const lyrUrl = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(bestMid)}&format=json&nobase64=1`;
    const lResp = await this._fetchWithTimeout(lyrUrl, { headers: qqHeaders }, 4500);
    if (!lResp || !lResp.ok) return null;
    try {
      const lJson = await lResp.json();
      const mainLrc = decodeHtmlEntities((lJson && lJson.lyric) || '').trim();
      const transLrc = decodeHtmlEntities((lJson && lJson.trans) || '').trim();
      if (!mainLrc) return null;
      const merged = mergeLrcWithTranslation(mainLrc, transLrc);
      if (merged.length > 0) {
        return { lyrics: merged, lyricsSource: 'qq' };
      }
    } catch (_) {}
    return null;
  }

  async _fetchLrclibLyrics(trackName, artistName, targetDurationMs = 0, targetAlbumName = '') {
    const cleanTitle = _cleanSearchTitle(trackName);
    const url = `https://lrclib.net/api/search?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(artistName || '')}`;
    const resp = await this._fetchWithTimeout(url, { headers: { 'User-Agent': NETEASE_HEADERS['User-Agent'] } }, 4000);
    if (!resp || !resp.ok) return null;
    try {
      const list = await resp.json();
      if (!Array.isArray(list) || !list.length) return null;
      let best = null;
      let bestScore = -100;
      for (const it of list) {
        if (!it || (!it.syncedLyrics && !it.plainLyrics)) continue;
        const baseScore = scoreTrackCandidate({
          targetTitle: trackName,
          targetArtist: artistName,
          targetAlbum: targetAlbumName,
          targetDurationMs,
          candTitle: it.trackName || it.name || '',
          candArtist: it.artistName || '',
          candAlbum: it.albumName || '',
          candDurationMs: (Number(it.duration) || 0) * 1000,
        });
        if (baseScore < 8) continue;
        const rankScore = baseScore + (it.syncedLyrics ? 2 : 0);
        if (rankScore > bestScore) {
          bestScore = rankScore;
          best = it;
        }
      }
      if (!best) return null;
      const rawLrc = best.syncedLyrics || best.plainLyrics || '';
      const parsed = parseLrcLyrics(rawLrc);
      if (parsed.length > 0) {
        return { lyrics: parsed, lyricsSource: 'lrclib' };
      }
    } catch (_) {}
    return null;
  }

  async _resolveOnlineEnrichment(
    serial,
    trackKey,
    trackName,
    artistName,
    knownArtUri = '',
    knownDurationMs = 0,
    needLyrics = true,
    hintSongId = '',
    hintSourcePkg = '',
    knownAlbumName = ''
  ) {
    if (!trackKey || this._effectiveDemoMode()) return;
    const reqGen = this._lyricsGeneration;
    if (this._enrichInflight.get(trackKey) === reqGen) return;

    const cachedCover = this._coverCache.has(trackKey);
    const cachedEnrich = this._enrichCache.get(trackKey) || {};
    const hasCachedLyrics = Array.isArray(cachedEnrich.lyrics) && cachedEnrich.lyrics.length > 0;
    const lyricsNegAt = this._lyricsNegCache.get(trackKey);
    const effectiveNeedLyrics = Boolean(
      needLyrics && !hasCachedLyrics && !(lyricsNegAt && Date.now() - lyricsNegAt < COVER_NEG_TTL_MS)
    );
    if (cachedCover && !effectiveNeedLyrics && (knownDurationMs > 0 || cachedEnrich.durationMs > 0)) {
      return;
    }
    const negAt = this._enrichNegCache.get(trackKey);
    if (negAt && Date.now() - negAt < COVER_NEG_TTL_MS) return;

    this._enrichInflight.set(trackKey, reqGen);
    try {
      let artUri = String(knownArtUri || '').trim();
      let albumName = String(knownAlbumName || cachedEnrich.albumName || '');
      let durationMs = Number(knownDurationMs || cachedEnrich.durationMs || 0);
      let lyrics = hasCachedLyrics ? cachedEnrich.lyrics : [];
      let lyricsSource = cachedEnrich.lyricsSource || '';
      let foundCover = null;

      // Tier 1: Query dumpsys media_session once per track for art URI, album name and duration
      if ((!artUri || !albumName) && serial && serial !== PC_LOCAL_SERIAL && this.adbManager && typeof this.adbManager.runAdb === 'function') {
        try {
          const { stdout } = await this.adbManager.runAdb(['-s', serial, 'shell', MEDIA_SESSION_DUMP_CMD], 4500);
          const ms = parseDumpsysMediaSession(stdout);
          if (ms) {
            if (!artUri && ms.artUri) artUri = ms.artUri;
            if (!albumName && ms.albumName) albumName = ms.albumName;
            if (!durationMs && ms.durationMs > 0) durationMs = ms.durationMs;
          }
        } catch (_) {}
      }
      this._lastMediaSessionMeta = { trackKey, albumName, artUri, durationMs, fetchedAt: Date.now() };

      if (!cachedCover && artUri) {
        if (/^https?:\/\//i.test(artUri)) {
          foundCover = await this._fetchUrlBuffer(artUri, 4000);
        } else if (/^content:\/\//i.test(artUri) && serial) {
          foundCover = await this._execContentRead(serial, artUri);
        }
      }

      const preferredProvider = this._getLyricsProvider();
      const allowNeteaseLyrics = preferredProvider === 'auto' || preferredProvider === 'netease';
      const providerOrder = preferredProvider === 'auto'
        ? ['netease', 'kugou', 'qq', 'lrclib']
        : [preferredProvider];

      // Tier 1.5: Local NetEase PC webdata cache (instant songId + local lyric file when present)
      let effectiveHintSongId = String(hintSongId || '');
      const pkgLow = String(hintSourcePkg || '').toLowerCase();
      const isPcNeteasePkg = pkgLow.includes('cloudmusic') || pkgLow.includes('netease');
      if (serial === PC_LOCAL_SERIAL && isPcNeteasePkg && !effectiveHintSongId && trackName) {
        const localHit = lookupLocalNeteaseTrack({ trackName, artistName, durationMs });
        if (localHit) {
          if (!albumName && localHit.albumName) albumName = localHit.albumName;
          if (!durationMs && localHit.durationMs > 0) durationMs = localHit.durationMs;
          if (allowNeteaseLyrics && effectiveNeedLyrics && !lyrics.length && localHit.localLyricHit) {
            if (localHit.yrcLrc) {
              const mergedYrc = mergeYrcWithTranslation(localHit.yrcLrc, localHit.ytransLrc || localHit.transLrc);
              if (mergedYrc.length > 0) {
                lyrics = mergedYrc;
                lyricsSource = 'netease_local_yrc';
              }
            }
            if (!lyrics.length && localHit.mainLrc) {
              const merged = mergeLrcWithTranslation(localHit.mainLrc, localHit.transLrc);
              if (merged.length > 0) {
                lyrics = merged;
                lyricsSource = 'netease_local';
              }
            }
          }
          if (localHit.songId) {
            effectiveHintSongId = localHit.songId;
          }
        }
      }

      // Tier 2: NetEase public API (cover + album + missing duration + bilingual lyrics when allowed)
      const isNeteaseHint =
        /^\d+$/.test(effectiveHintSongId) &&
        (isPcNeteasePkg || ['com.netease.cloudmusic', 'com.netease.cloudmusic.lite', 'com.hihonor.cloudmusic'].includes(pkgLow));
      const wantNetease =
        (isNeteaseHint || trackName) && ((!cachedCover && !foundCover) || !durationMs || (allowNeteaseLyrics && effectiveNeedLyrics && !lyrics.length));
      if (wantNetease) {
        const song = isNeteaseHint
          ? { id: effectiveHintSongId }
          : await this._lookupNeteaseSong(trackName, artistName, durationMs, albumName);
        if (song && song.id) {
          if (!albumName && song.album && song.album.name) {
            albumName = String(song.album.name);
          }
          if (!durationMs && Number(song.duration) > 0) {
            durationMs = Math.round(Number(song.duration));
          }

          if (!cachedCover && !foundCover) {
            // Prefer v3 song/detail which returns the per-song cover (songs[0].al.picUrl)
            // rather than v1 song/detail which only returns the shared EP/album cover.
            let picUrl = '';
            const v3Resp = await this._fetchWithTimeout(
              'https://music.163.com/api/v3/song/detail',
              {
                method: 'POST',
                headers: { ...NETEASE_HEADERS, 'Content-Type': 'application/x-www-form-urlencoded' },
                body: `c=${encodeURIComponent(JSON.stringify([{ id: Number(song.id) || String(song.id) }]))}`,
              },
              4500
            );
            if (v3Resp && v3Resp.ok) {
              try {
                const v3Json = await v3Resp.json();
                const v3Song = v3Json && Array.isArray(v3Json.songs) ? v3Json.songs[0] : null;
                if (!albumName && v3Song && v3Song.al && v3Song.al.name) {
                  albumName = String(v3Song.al.name);
                }
                if (!durationMs && v3Song && Number(v3Song.dt) > 0) {
                  durationMs = Math.round(Number(v3Song.dt));
                }
                if (v3Song && v3Song.al && v3Song.al.picUrl) {
                  picUrl = String(v3Song.al.picUrl);
                }
              } catch (_) {}
            }

            if (!picUrl) {
              const detResp = await this._fetchWithTimeout(
                `https://music.163.com/api/song/detail/?ids=[${encodeURIComponent(String(song.id))}]`,
                { headers: NETEASE_HEADERS },
                4500
              );
              if (detResp && detResp.ok) {
                try {
                  const detJson = await detResp.json();
                  const detSong = detJson && Array.isArray(detJson.songs) ? detJson.songs[0] : null;
                  if (!albumName && detSong && detSong.album && detSong.album.name) {
                    albumName = String(detSong.album.name);
                  }
                  if (!durationMs && detSong && Number(detSong.duration) > 0) {
                    durationMs = Math.round(Number(detSong.duration));
                  }
                  if (detSong && detSong.album && detSong.album.picUrl) {
                    picUrl = String(detSong.album.picUrl);
                  }
                } catch (_) {}
              }
            }

            if (picUrl) {
              const hiPic = picUrl.includes('?') ? picUrl : `${picUrl}?param=300y300`;
              foundCover = await this._fetchUrlBuffer(hiPic, 4500, NETEASE_HEADERS);
            }
          }

          if (allowNeteaseLyrics && effectiveNeedLyrics && !lyrics.length) {
            const parseNeteaseLyricPayload = (lyrJson) => {
              if (!lyrJson || typeof lyrJson !== 'object') return false;
              const yrcLrc = (lyrJson.yrc && lyrJson.yrc.lyric) || '';
              const yTransLrc = String((lyrJson.ytlrc && lyrJson.ytlrc.lyric) || '').trim();
              const mainLrc = (lyrJson.lrc && lyrJson.lrc.lyric) || '';
              const transLrc = String((lyrJson.tlyric && lyrJson.tlyric.lyric) || '').trim();
              if (yrcLrc) {
                const effTrans = (yTransLrc && parseLrcLyrics(yTransLrc).length > 0) ? yTransLrc : transLrc;
                const mergedYrc = mergeYrcWithTranslation(yrcLrc, effTrans);
                if (mergedYrc.length > 0) {
                  lyrics = mergedYrc;
                  lyricsSource = 'netease_yrc';
                  return true;
                }
              }
              if (mainLrc) {
                const merged = mergeLrcWithTranslation(mainLrc, transLrc);
                if (merged.length > 0) {
                  lyrics = merged;
                  lyricsSource = 'netease';
                  return true;
                }
              }
              return false;
            };

            const if3Resp = await this._fetchWithTimeout(
              `https://interface3.music.163.com/api/song/lyric?id=${encodeURIComponent(String(song.id))}&lv=1&tv=1&yv=1&rv=1`,
              { headers: NETEASE_HEADERS },
              4500
            );
            if (if3Resp && if3Resp.ok) {
              try {
                parseNeteaseLyricPayload(await if3Resp.json());
              } catch (_) {}
            }

            if (!lyrics.length) {
              const lyrResp = await this._fetchWithTimeout(
                `https://music.163.com/api/song/lyric?id=${encodeURIComponent(String(song.id))}&lv=1&tv=1`,
                { headers: NETEASE_HEADERS },
                4500
              );
              if (lyrResp && lyrResp.ok) {
                try {
                  parseNeteaseLyricPayload(await lyrResp.json());
                } catch (_) {}
              }
            }
          }
        }
      }

      // Tier 3: iTunes Search API cover fallback
      if (!cachedCover && !foundCover && trackName) {
        const cleanTitle = _cleanSearchTitle(trackName);
        const itunesUrls = [
          `https://itunes.apple.com/search?term=${encodeURIComponent(`${trackName} ${artistName || ''}`.trim())}&entity=song&limit=3&country=cn`,
        ];
        if (cleanTitle && cleanTitle !== trackName) {
          itunesUrls.push(
            `https://itunes.apple.com/search?term=${encodeURIComponent(`${cleanTitle} ${artistName || ''}`.trim())}&entity=song&limit=3`
          );
        }
        const tLow = cleanTitle.toLowerCase();
        const aLow = String(artistName || '').toLowerCase();
        for (const url of itunesUrls) {
          const resp = await this._fetchWithTimeout(url, {}, 4000);
          if (!resp || !resp.ok) continue;
          try {
            const json = await resp.json();
            const results = Array.isArray(json && json.results) ? json.results : [];
            if (!results.length) continue;
            const hit =
              results.find(
                (r) =>
                  String(r.trackName || '').toLowerCase().includes(tLow) &&
                  (!aLow || String(r.artistName || '').toLowerCase().includes(aLow))
              ) || results[0];
            if (hit && hit.artworkUrl100) {
              const hiUrl = String(hit.artworkUrl100).replace(/100x100bb/i, '300x300bb');
              foundCover = await this._fetchUrlBuffer(hiUrl, 4000);
            }
            if (!albumName && hit && hit.collectionName) {
              albumName = String(hit.collectionName);
            }
            if (!durationMs && hit && Number(hit.trackTimeMillis) > 0) {
              durationMs = Math.round(Number(hit.trackTimeMillis));
            }
            if (foundCover) break;
          } catch (_) {}
        }
      }

      // Tier 4: Additional selectable lyrics providers (kugou / qq / lrclib)
      if (effectiveNeedLyrics && !lyrics.length && trackName) {
        for (const prov of providerOrder) {
          if (prov === 'netease') continue;
          let hit = null;
          if (prov === 'kugou') {
            hit = await this._fetchKugouLyrics(trackName, artistName, durationMs, albumName);
          } else if (prov === 'qq') {
            hit = await this._fetchQqMusicLyrics(trackName, artistName, durationMs, albumName);
          } else if (prov === 'lrclib') {
            hit = await this._fetchLrclibLyrics(trackName, artistName, durationMs, albumName);
          }
          if (hit && Array.isArray(hit.lyrics) && hit.lyrics.length > 0) {
            lyrics = hit.lyrics;
            lyricsSource = hit.lyricsSource || prov;
            break;
          }
        }
      }

      const isFreshLyricsGen = reqGen === this._lyricsGeneration;
      if (foundCover) {
        this._putCoverCache(trackKey, foundCover.buffer, foundCover.contentType);
      }

      if (isFreshLyricsGen && effectiveNeedLyrics) {
        if (lyrics.length > 0) this._lyricsNegCache.delete(trackKey);
        else this._lyricsNegCache.set(trackKey, Date.now());
      }

      const effectiveLyrics = isFreshLyricsGen && lyrics.length > 0 ? lyrics : undefined;
      const effectiveLyricsSource = isFreshLyricsGen && lyrics.length > 0 ? (lyricsSource || undefined) : undefined;
      const hasAnyEnrich = Boolean(foundCover || albumName || durationMs > 0 || effectiveLyrics);
      if (hasAnyEnrich) {
        this._enrichNegCache.delete(trackKey);
        const cachePatch = {
          albumName: albumName || undefined,
          durationMs: durationMs > 0 ? durationMs : undefined,
        };
        if (effectiveLyrics) {
          cachePatch.lyrics = effectiveLyrics;
          cachePatch.lyricsSource = effectiveLyricsSource;
        }
        this._putEnrichCache(trackKey, cachePatch);
      } else if (isFreshLyricsGen) {
        this._enrichNegCache.set(trackKey, Date.now());
      }

      if (this._state.trackKey === trackKey && hasAnyEnrich) {
        const nextLyrics = this._state.lyrics.length > 0
          ? this._state.lyrics
          : (effectiveLyrics || []);
        const nextLyricsSource = this._state.lyrics.length > 0
          ? this._state.lyricsSource
          : (effectiveLyricsSource || '');
        const nextCoverReady = this._coverCache.has(trackKey);
        this._setState({
          ...this._state,
          albumName: this._state.albumName || albumName,
          durationMs: this._state.durationMs > 0 ? this._state.durationMs : durationMs,
          coverUrl: nextCoverReady ? `/api/adb/music/cover?key=${encodeURIComponent(trackKey)}` : this._state.coverUrl,
          hasCover: nextCoverReady || this._state.hasCover,
          lyrics: nextLyrics,
          hasLyrics: nextLyrics.length > 0,
          hasWordLyrics: nextLyrics.some((l) => Array.isArray(l && l.words) && l.words.length > 0),
          lyricsSource: nextLyricsSource,
          capabilities: {
            ...this._state.capabilities,
            lyrics: this._state.capabilities.lyrics || nextLyrics.length > 0,
          },
          updatedAt: Date.now(),
        });
      }
    } finally {
      if (this._enrichInflight.get(trackKey) === reqGen) {
        this._enrichInflight.delete(trackKey);
      }
    }
  }

  async _probeSerial(serial, { force = false } = {}) {
    if (serial === PC_LOCAL_SERIAL) {
      if (!this._hasPcProvider()) {
        return { serial, parsed: null, source: 'windows_smtc', error: '电脑媒体监听不可用', cachedSupport: false };
      }
      try {
        const missingPcCover = Boolean(
          this._state.serial === PC_LOCAL_SERIAL
          && this._state.trackKey
          && !this._coverCache.has(this._state.trackKey)
        );
        const res = await this.pcMusicProvider.poll({ force: Boolean(force || missingPcCover) });
        if (!res || !res.ok || !res.hasTrack) {
          return {
            serial,
            parsed: null,
            source: 'windows_smtc',
            error: res && !res.ok ? String(res.error || '') : '',
            cachedSupport: false,
          };
        }
        const trackName = String(res.trackName || '').trim();
        const artistName = String(res.artistName || '').trim();
        const packageName = String(res.sourceAppId || '').trim();
        const trackKey = buildTrackKey(trackName, artistName, packageName);
        if (trackKey && typeof res.thumbnailBase64 === 'string' && res.thumbnailBase64.length > 24) {
          try {
            const buf = Buffer.from(res.thumbnailBase64, 'base64');
            const mime = _detectImageMime(buf);
            if (mime && buf.length > 16 && buf.length <= COVER_MAX_BYTES) {
              this._putCoverCache(trackKey, buf, mime);
            }
          } catch (_) {}
        }
        return {
          serial,
          parsed: {
            hasTrack: Boolean(trackName || artistName),
            isPlaying: Boolean(res.isPlaying),
            trackName,
            artistName,
            albumName: String(res.albumName || '').trim(),
            positionMs: Math.max(0, Math.round(Number(res.positionMs) || 0)),
            durationMs: Math.max(0, Math.round(Number(res.durationMs) || 0)),
            packageName,
            isFavorite: false,
            artUri: '',
            loopMode: null,
          },
          source: 'windows_smtc',
          error: '',
          cachedSupport: false,
          pcCapabilities: {
            playPause: true,
            skip: true,
            seek: Boolean(res.canSeek),
          },
        };
      } catch (err) {
        return {
          serial,
          parsed: null,
          source: 'windows_smtc',
          error: err && err.message ? err.message : '读取电脑媒体状态失败',
          cachedSupport: false,
        };
      }
    }

    if (force) this._afSupportBySerial.delete(serial);
    const cachedSupport = this._getAfSupport(serial);

    let parsed = null;
    let source = 'none';
    let error = '';

    if (cachedSupport !== false) {
      const afRes = await this._execAppFunction(serial, 'getPlaybackState', {});
      if (afRes.ok) {
        this._setAfSupport(serial, true);
        parsed = parsePlaybackStateData(afRes.data);
        source = 'appfunctions';
      } else if (afRes.unsupported) {
        this._setAfSupport(serial, false);
        this._log('info', `设备 ${serial} 不支持 AppFunctions，降级为 media_session: ${afRes.error}`);
      } else {
        error = afRes.error || '';
      }
    }

    if (!parsed) {
      try {
        const { stdout } = await this.adbManager.runAdb(['-s', serial, 'shell', MEDIA_SESSION_DUMP_CMD], 4500);
        const ms = parseDumpsysMediaSession(stdout);
        if (ms) {
          parsed = ms;
          source = 'media_session';
          error = '';
        } else {
          source = cachedSupport === false ? 'media_session' : 'none';
        }
      } catch (err) {
        if (!error) error = err && err.message ? err.message : '读取媒体会话失败';
      }
    }

    if (parsed && isReverseAudioReceiverTrack(parsed)) {
      parsed = null;
      source = 'none';
      error = '';
    }

    return { serial, parsed, source, error, cachedSupport };
  }

  async pollOnce({ force = false } = {}) {
    if (this._effectiveDemoMode()) {
      const st = this._buildDemoState();
      this._state = st;
      this.emit('update', this._cloneState(st));
      return this._cloneState(st);
    }
    if (this._busy) return this._cloneState(this._state);

    const candidates = this._getCandidateSerials();
    if (!candidates.length) {
      return this._setState(_emptyState({ demoMode: false, serial: '' }));
    }

    const lockedSerial =
      this._selectedSerial && this._selectedSerial !== 'auto' ? this._selectedSerial : '';
    const ordered = [];
    if (lockedSerial) {
      if (candidates.includes(lockedSerial)) ordered.push(lockedSerial);
    } else {
      const wantPcFirst = Boolean(this.preferPcMusic && this.preferPcMusic());
      if (wantPcFirst && candidates.includes(PC_LOCAL_SERIAL)) {
        ordered.push(PC_LOCAL_SERIAL);
      } else if (this._state.serial && this._state.hasTrack && candidates.includes(this._state.serial)) {
        ordered.push(this._state.serial);
      }
      for (const s of candidates) {
        if (!ordered.includes(s)) ordered.push(s);
      }
    }

    if (!ordered.length) {
      return this._setState({
        ..._emptyState({ demoMode: false, serial: '' }),
        selectedSerial: this._selectedSerial || 'auto',
        devices: this._getDeviceOptions(),
      });
    }

    this._busy = true;
    try {
      let chosen = null;
      if (lockedSerial) {
        chosen = await this._probeSerial(lockedSerial, { force });
      } else {
        // Smart select: prefer actively PLAYING device > current/first device with a track > first device
        const probedList = [];
        for (const s of ordered) {
          const probed = await this._probeSerial(s, { force });
          probedList.push(probed);
          if (probed.parsed && probed.parsed.hasTrack && probed.parsed.isPlaying) {
            chosen = probed;
            break;
          }
        }
        if (!chosen) {
          chosen = probedList.find((p) => p.parsed && p.parsed.hasTrack) || probedList[0];
        }
      }

      const { serial, parsed, source, error, pcCapabilities } = chosen;
      if (!parsed || !parsed.hasTrack) {
        const empty = _emptyState({
          demoMode: false,
          serial,
          source,
          error: error && !parsed ? error : '',
        });
        empty.available = Boolean(lockedSerial && serial);
        empty.selectedSerial = this._selectedSerial || 'auto';
        empty.deviceName = this._resolveDeviceLabel(serial);
        empty.devices = this._getDeviceOptions();
        return this._setState(empty);
      }

      const trackKey = buildTrackKey(parsed.trackName, parsed.artistName, parsed.packageName);
      const prevTrackKey = this._state.trackKey;
      const isAf = source === 'appfunctions';
      const isPc = source === 'windows_smtc';

      let deviceLyrics = this._state.trackKey === trackKey && this._state.lyricsSource === 'appfunctions'
        ? this._state.lyrics
        : [];
      let hintSongId = '';
      let hintSourcePkg = '';
      if (isAf && (trackKey !== prevTrackKey || force || !this._lyricsCache.has(trackKey))) {
        const fetched = await this._fetchLyricsFromDevice(serial, trackKey, { force });
        deviceLyrics = fetched.lines;
        hintSongId = fetched.songId || '';
        hintSourcePkg = fetched.sourcePkg || '';
      } else if (isAf && this._lyricsCache.has(trackKey)) {
        const cached = this._lyricsCache.get(trackKey);
        hintSongId = cached.songId || '';
        hintSourcePkg = cached.sourcePkg || '';
      } else if (!isAf) {
        deviceLyrics = [];
      }

      const enrich = this._enrichCache.get(trackKey) || {};
      const lyrics = deviceLyrics.length > 0 ? deviceLyrics : (Array.isArray(enrich.lyrics) ? enrich.lyrics : []);
      const lyricsSource =
        deviceLyrics.length > 0
          ? 'appfunctions'
          : (Array.isArray(enrich.lyrics) && enrich.lyrics.length > 0 ? (enrich.lyricsSource || 'online') : '');

      const cachedCover = this._coverCache.has(trackKey);
      const cachedAppIcon = Boolean(parsed.packageName && this._appIconCache.has(parsed.packageName));
      const albumName =
        parsed.albumName ||
        enrich.albumName ||
        (this._lastMediaSessionMeta.trackKey === trackKey ? this._lastMediaSessionMeta.albumName : '') ||
        (prevTrackKey === trackKey ? this._state.albumName : '');
      const durationMs =
        parsed.durationMs > 0
          ? parsed.durationMs
          : (enrich.durationMs > 0
              ? enrich.durationMs
              : (this._lastMediaSessionMeta.trackKey === trackKey ? this._lastMediaSessionMeta.durationMs : 0));

      const appKey = `${serial}|${parsed.packageName || ''}`;
      const resolvedLoopMode =
        parsed.loopMode !== null && LOOP_MODE_LABELS[parsed.loopMode]
          ? parsed.loopMode
          : this._loopModeByApp.has(appKey)
            ? this._loopModeByApp.get(appKey)
            : null;
      if (parsed.loopMode !== null && LOOP_MODE_LABELS[parsed.loopMode]) {
        this._loopModeByApp.set(appKey, parsed.loopMode);
      }

      const nextState = {
        available: true,
        hasTrack: true,
        isPlaying: Boolean(parsed.isPlaying),
        trackName: parsed.trackName,
        artistName: parsed.artistName,
        albumName,
        positionMs: parsed.positionMs,
        durationMs,
        packageName: parsed.packageName,
        appName: resolveAppDisplayName(parsed.packageName),
        isFavorite: Boolean(parsed.isFavorite),
        loopMode: resolvedLoopMode,
        loopModeLabel:
          resolvedLoopMode !== null && LOOP_MODE_LABELS[resolvedLoopMode]
            ? LOOP_MODE_LABELS[resolvedLoopMode]
            : '',
        trackKey,
        coverUrl: cachedCover ? `/api/adb/music/cover?key=${encodeURIComponent(trackKey)}` : '',
        hasCover: cachedCover,
        appIconUrl: cachedAppIcon ? `/api/adb/music/app-icon?pkg=${encodeURIComponent(parsed.packageName)}` : '',
        lyrics,
        hasLyrics: lyrics.length > 0,
        hasWordLyrics: lyrics.some((l) => Array.isArray(l && l.words) && l.words.length > 0),
        lyricsSource,
        source,
        serial,
        selectedSerial: this._selectedSerial || 'auto',
        deviceName: this._resolveDeviceLabel(serial),
        devices: this._getDeviceOptions(),
        demoMode: false,
        capabilities: isPc
          ? {
              playPause: pcCapabilities ? pcCapabilities.playPause !== false : true,
              skip: pcCapabilities ? pcCapabilities.skip !== false : true,
              favorite: false,
              seek: Boolean(pcCapabilities && pcCapabilities.seek),
              lyrics: lyrics.length > 0,
              loopMode: false,
            }
          : {
              playPause: true,
              skip: true,
              favorite: isAf,
              seek: isAf,
              lyrics: isAf || lyrics.length > 0,
              loopMode: isAf,
            },
        updatedAt: Date.now(),
        error: '',
      };

      const emitted = this._setState(nextState);
      if (force) {
        this._enrichNegCache.delete(trackKey);
        this._lyricsNegCache.delete(trackKey);
      }
      const lyricsNegAt = this._lyricsNegCache.get(trackKey);
      const lyricsNegFresh = Boolean(lyricsNegAt && Date.now() - lyricsNegAt < COVER_NEG_TTL_MS);
      const needLyrics =
        deviceLyrics.length === 0
        && !(Array.isArray(enrich.lyrics) && enrich.lyrics.length > 0)
        && (force || !lyricsNegFresh);
      if (force || !cachedCover || needLyrics || durationMs <= 0) {
        this._resolveOnlineEnrichment(
          serial,
          trackKey,
          parsed.trackName,
          parsed.artistName,
          isPc ? '' : parsed.artUri,
          durationMs,
          needLyrics,
          hintSongId,
          hintSourcePkg || parsed.packageName,
          albumName
        ).catch(() => {});
      }
      if (!isPc && parsed.packageName && !cachedAppIcon) {
        this._resolveAppIconAsync(serial, parsed.packageName).catch(() => {});
      }
      return emitted;
    } finally {
      this._busy = false;
    }
  }

  async refresh() {
    if (this._effectiveDemoMode()) {
      const st = this._buildDemoState();
      this._state = st;
      this.emit('update', this._cloneState(st));
      return this._cloneState(st);
    }
    if (this._state.trackKey) {
      this._enrichNegCache.delete(this._state.trackKey);
      this._lyricsNegCache.delete(this._state.trackKey);
    }
    return this.pollOnce({ force: true });
  }

  _scheduleConfirmRefresh() {
    if (this._confirmTimer) clearTimeout(this._confirmTimer);
    if (this._confirmTimer2) clearTimeout(this._confirmTimer2);
    this._confirmTimer = setTimeout(() => {
      this._confirmTimer = null;
      if (!this._running || this._effectiveDemoMode()) return;
      this.pollOnce({ force: false }).catch(() => {});
    }, 450);
    if (typeof this._confirmTimer.unref === 'function') this._confirmTimer.unref();
    this._confirmTimer2 = setTimeout(() => {
      this._confirmTimer2 = null;
      if (!this._running || this._effectiveDemoMode()) return;
      this.pollOnce({ force: false }).catch(() => {});
    }, 1400);
    if (typeof this._confirmTimer2.unref === 'function') this._confirmTimer2.unref();
  }

  async control(action, payload = {}) {
    const rawAct = String(action || '').trim();
    const act = rawAct === 'toggle' ? (this.getState().isPlaying ? 'pause' : 'play') : rawAct;
    const valid = new Set(['play', 'pause', 'next', 'previous', 'toggleFavorite', 'seekTo', 'switchLoopMode']);
    if (!valid.has(act)) {
      return { ok: false, error: `不支持的音乐控制动作: ${rawAct || '(空)'}` };
    }

    if (this._effectiveDemoMode()) {
      this._advanceDemoPosition();
      const track = DEMO_TRACKS[this._demoIdx];
      if (act === 'play') this._demoPlaying = true;
      else if (act === 'pause') this._demoPlaying = false;
      else if (act === 'next') {
        this._demoIdx = (this._demoIdx + 1) % DEMO_TRACKS.length;
        this._demoPositionMs = 0;
        this._demoPlaying = true;
      } else if (act === 'previous') {
        this._demoIdx = (this._demoIdx - 1 + DEMO_TRACKS.length) % DEMO_TRACKS.length;
        this._demoPositionMs = 0;
        this._demoPlaying = true;
      } else if (act === 'toggleFavorite') {
        this._demoFavorites.set(track.key, !this._demoFavorites.get(track.key));
      } else if (act === 'seekTo') {
        const pos = Math.max(0, Math.min(track.durationMs, Math.round(Number(payload && payload.positionMs) || 0)));
        this._demoPositionMs = pos;
      } else if (act === 'switchLoopMode') {
        this._demoLoopMode = (this._demoLoopMode % 3) + 1;
      }
      this._demoLastTickMs = Date.now();
      const st = this._buildDemoState();
      this._state = st;
      this.emit('update', this._cloneState(st));
      return { ok: true, state: this._cloneState(st), source: 'demo' };
    }

    const requestedSerial = String((payload && payload.serial) || '').trim();
    const candidates = this._getCandidateSerials();
    const serial = (requestedSerial && (candidates.includes(requestedSerial) || requestedSerial === this._state.serial))
      ? requestedSerial
      : this._getCurrentSerial();
    if (!serial) {
      return { ok: false, error: '当前没有已连接的音乐来源设备' };
    }

    if (serial === PC_LOCAL_SERIAL) {
      if (act === 'toggleFavorite' || act === 'switchLoopMode') {
        return { ok: false, unsupported: true, error: '电脑系统媒体控制暂不支持该操作' };
      }
      if (!this._hasPcProvider() || typeof this.pcMusicProvider.control !== 'function') {
        return { ok: false, error: '电脑媒体控制不可用' };
      }
      const sourceAppId = String((payload && payload.sourceAppId) || this._state.packageName || '').trim();
      const pcRes = await this.pcMusicProvider.control(act, { ...payload, sourceAppId });
      if (!pcRes || !pcRes.ok) {
        this._log('warn', `电脑音乐控制失败 (${act}): ${(pcRes && pcRes.error) || '未知错误'}`);
        return { ok: false, error: (pcRes && pcRes.error) || '电脑媒体控制失败' };
      }
      const src = pcRes.method === 'media_key' ? 'windows_media_key' : 'windows_smtc';
      this._log('info', `已执行电脑音乐控制: ${act} (${src})`);
      const optimistic = { ...this._state, updatedAt: Date.now() };
      if (act === 'play') optimistic.isPlaying = true;
      else if (act === 'pause') optimistic.isPlaying = false;
      else if (act === 'seekTo') optimistic.positionMs = Math.max(0, Math.round(Number(payload && payload.positionMs) || 0));
      const st = this._setState(optimistic);
      this._scheduleConfirmRefresh();
      return { ok: true, state: st, source: src };
    }

    const afSupported = this._getAfSupport(serial);
    const shouldTryAf =
      afSupported !== false &&
      (this._state.source !== 'media_session' || act === 'toggleFavorite' || act === 'seekTo' || act === 'switchLoopMode');
    if (shouldTryAf) {
      const params =
        act === 'seekTo'
          ? { positionMs: Math.max(0, Math.round(Number(payload && payload.positionMs) || 0)) }
          : {};
      const afRes = await this._execAppFunction(serial, act, params);
      if (afRes.ok) {
        this._setAfSupport(serial, true);
        const optimistic = { ...this._state, updatedAt: Date.now() };
        if (act === 'play') optimistic.isPlaying = true;
        else if (act === 'pause') optimistic.isPlaying = false;
        else if (act === 'toggleFavorite') optimistic.isFavorite = !optimistic.isFavorite;
        else if (act === 'seekTo') optimistic.positionMs = params.positionMs;
        else if (act === 'switchLoopMode') {
          const lm = resolveNextLoopModeAfterSwitch(afRes.data, this._state.loopMode);
          optimistic.loopMode = lm;
          optimistic.loopModeLabel = LOOP_MODE_LABELS[lm] || '';
          this._loopModeByApp.set(`${serial}|${optimistic.packageName || ''}`, lm);
        }
        const st = this._setState(optimistic);
        this._scheduleConfirmRefresh();
        return { ok: true, state: st, source: 'appfunctions' };
      }
      if (afRes.unsupported) {
        this._setAfSupport(serial, false);
      } else if (act === 'toggleFavorite' || act === 'seekTo' || act === 'switchLoopMode') {
        return { ok: false, unsupported: false, error: afRes.error || 'AppFunction 控制失败' };
      }
    }

    // Fallback: Android media_session dispatch / keyevent
    if (act === 'toggleFavorite' || act === 'seekTo' || act === 'switchLoopMode') {
      return {
        ok: false,
        unsupported: true,
        error: '当前设备未启用原子随身听 AppFunctions（需 Android 16+）',
      };
    }

    const keyMap = { play: 126, pause: 127, next: 87, previous: 88 };
    const keyCode = rawAct === 'toggle' ? 85 : keyMap[act];
    let dispatched = false;
    let usedSource = 'media_session';
    if (!this._preferKeyeventBySerial.has(serial)) {
      try {
        const { stdout, stderr } = await this.adbManager.runAdb(
          ['-s', serial, 'shell', `cmd media_session dispatch ${act}`],
          4000
        );
        const out = `${stdout || ''}\n${stderr || ''}`.trim();
        const hasErr = /(Unknown|Error|Exception|not found|No active|Permission|Denied|Usage:|Invalid|Failed|Security|cannot|unable)/i.test(out);
        if (!hasErr && /dispatch/i.test(out)) {
          dispatched = true;
        } else if (out) {
          this._log('info', `media_session dispatch 未确认 (${act}): ${out.slice(0, 120)}`);
        }
      } catch (err) {
        this._log('warn', `media_session dispatch 异常 (${act}): ${err && err.message ? err.message : err}`);
        dispatched = false;
      }

      if (dispatched && this._state.serial === serial && this._state.hasTrack) {
        const beforeTitle = this._state.trackName || '';
        const beforePosMs = Number(this._state.positionMs) || 0;
        await new Promise((r) => setTimeout(r, 350));
        try {
          const { stdout: checkOut } = await this.adbManager.runAdb(['-s', serial, 'shell', MEDIA_SESSION_DUMP_CMD], 3500);
          const after = parseDumpsysMediaSession(checkOut);
          if (after && after.hasTrack) {
            let changed = true;
            if (act === 'play') changed = Boolean(after.isPlaying);
            else if (act === 'pause') changed = !after.isPlaying;
            else if (act === 'next' || act === 'previous') {
              const titleChanged = Boolean(beforeTitle && after.trackName && after.trackName !== beforeTitle);
              const posReset = beforePosMs > 3000 && Number(after.positionMs) < 2500;
              changed = titleChanged || posReset;
            }
            if (!changed) {
              this._preferKeyeventBySerial.add(serial);
              this._log('info', `media_session dispatch 无实际状态变化 (${act})，改用 input keyevent ${keyCode} 兜底`);
              dispatched = false;
            }
          }
        } catch (_) {}
      }
    }

    if (!dispatched) {
      try {
        await this.adbManager.runAdb(['-s', serial, 'shell', `input keyevent ${keyCode}`], 4000);
        dispatched = true;
        usedSource = 'keyevent';
      } catch (err) {
        this._log('warn', `input keyevent 失败 (${act}/${keyCode}): ${err && err.message ? err.message : err}`);
        return { ok: false, error: err && err.message ? err.message : '媒体控制命令失败' };
      }
    }

    this._log('info', `已执行设备音乐控制: ${act} (${usedSource}, ${serial})`);
    const optimistic = { ...this._state, updatedAt: Date.now() };
    if (act === 'play') optimistic.isPlaying = true;
    else if (act === 'pause') optimistic.isPlaying = false;
    const st = this._setState(optimistic);
    this._scheduleConfirmRefresh();
    return { ok: true, state: st, source: usedSource };
  }
}

module.exports = {
  PC_LOCAL_SERIAL,
  APP_FUNCTION_PKG,
  MEDIA_CONTROL_PREFIX,
  APP_FUNCTION_METHODS,
  LOOP_MODE_LABELS,
  resolveNextLoopModeAfterSwitch,
  resolveAppDisplayName,
  buildTrackKey,
  isReverseAudioReceiverTrack,
  parseAppFunctionOutput,
  parsePlaybackStateData,
  parseDeviceLyricsPayload,
  parseLrcLyrics,
  parseYrcLyrics,
  decryptKrcBuffer,
  parseKrcLyrics,
  normalizeTrackMatchText,
  scoreTrackCandidate,
  mergeYrcWithTranslation,
  mergeLrcWithTranslation,
  parseDumpsysMediaSession,
  pickBestApkIconEntry,
  AdbMusicMonitor,
};
