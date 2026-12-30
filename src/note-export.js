'use strict';

const zlib = require('zlib');
const path = require('path');

/* ======================== File Naming & HTTP Headers ======================== */

function sanitizeExportFileName(name, fallback = 'note') {
  let cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();
  if (!cleaned) return fallback;
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  return cleaned.length > 80 ? cleaned.slice(0, 80).trim() : cleaned;
}

function buildContentDisposition(filename, disposition = 'attachment') {
  const disp = disposition === 'inline' ? 'inline' : 'attachment';
  const safe = String(filename || 'note').replace(/[\r\n"]/g, '_');
  const asciiFallback = safe.replace(/[\\;]/g, '_').replace(/[^\x20-\x7e]/g, '_').replace(/_{2,}/g, '_') || 'note';
  const encoded = encodeURIComponent(safe).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\*/g, '%2A');
  return `${disp}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/* ======================== Pure-JS ZIP Builder ======================== */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const year = Math.max(1980, d.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  return { dosDate, dosTime };
}

function createZipBuffer(entries = []) {
  const localParts = [];
  const centralParts = [];
  const { dosDate, dosTime } = toDosDateTime();
  let offset = 0;

  const seenNames = new Set();

  for (const entry of entries) {
    if (!entry || !entry.name) continue;
    const normalizedInput = String(entry.name).replace(/\\/g, '/');
    if (/[\x00-\x1f]/.test(normalizedInput)) {
      throw new Error(`非法 ZIP 条目路径: ${entry.name}`);
    }
    const stripped = normalizedInput.replace(/^\/+/, '');
    if (!stripped || /^[A-Za-z]:/.test(stripped)) {
      throw new Error(`非法 ZIP 条目路径: ${entry.name}`);
    }
    const segs = stripped.split('/');
    if (segs.some((seg) => seg === '..')) {
      throw new Error(`禁止 ZIP 路径穿越: ${entry.name}`);
    }
    const rawName = path.posix.normalize(stripped).replace(/^\/+/, '');
    if (!rawName || rawName === '.' || rawName.startsWith('..')) {
      throw new Error(`非法 ZIP 条目路径: ${entry.name}`);
    }
    if (seenNames.has(rawName.toLowerCase())) continue;
    seenNames.add(rawName.toLowerCase());
    const nameBuf = Buffer.from(rawName, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data || ''), 'utf8');
    const crc = crc32(dataBuf);
    const shouldCompress = entry.compress !== false && dataBuf.length > 0;
    let method = 0;
    let compBuf = dataBuf;
    if (shouldCompress) {
      const deflated = zlib.deflateRawSync(dataBuf, { level: 6 });
      if (deflated.length < dataBuf.length) {
        method = 8;
        compBuf = deflated;
      }
    }

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra len

    localParts.push(lfh, nameBuf, compBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt16LE(0, 34); // disk start
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(0, 38); // external attrs
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk num
  eocd.writeUInt16LE(0, 6); // central dir disk
  eocd.writeUInt16LE(centralParts.length / 2, 8);
  eocd.writeUInt16LE(centralParts.length / 2, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/* ======================== Image Dimension & MIME Helpers ======================== */

function guessImageExtFromMime(mimeType = '', fallbackName = '') {
  const mt = String(mimeType || '').toLowerCase();
  if (mt.includes('png')) return 'png';
  if (mt.includes('jpeg') || mt.includes('jpg')) return 'jpg';
  if (mt.includes('gif')) return 'gif';
  if (mt.includes('webp')) return 'webp';
  if (mt.includes('bmp')) return 'bmp';
  const ext = path.extname(String(fallbackName || '')).toLowerCase().replace(/^\./, '');
  if (ext === 'jpeg') return 'jpg';
  if (['png', 'jpg', 'gif', 'webp', 'bmp'].includes(ext)) return ext;
  return 'png';
}

function readImageDimensions(buf, mimeType = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return { width: 640, height: 420 };

  // PNG
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString('ascii', 12, 16) === 'IHDR') {
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    if (w > 0 && h > 0) return { width: w, height: h };
  }

  // GIF
  if (buf.length >= 10 && (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a')) {
    const w = buf.readUInt16LE(6);
    const h = buf.readUInt16LE(8);
    if (w > 0 && h > 0) return { width: w, height: h };
  }

  // JPEG
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const segLen = buf.readUInt16BE(i + 2);
      if (segLen < 2) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const h = buf.readUInt16BE(i + 5);
        const w = buf.readUInt16BE(i + 7);
        if (w > 0 && h > 0) return { width: w, height: h };
        break;
      }
      i += 2 + segLen;
    }
  }

  // WebP
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunkType = buf.toString('ascii', 12, 16);
    if (chunkType === 'VP8X' && buf.length >= 30) {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      if (w > 0 && h > 0) return { width: w, height: h };
    } else if (chunkType === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      const w = (bits & 0x3fff) + 1;
      const h = ((bits >> 14) & 0x3fff) + 1;
      if (w > 0 && h > 0) return { width: w, height: h };
    } else if (chunkType === 'VP8 ' && buf.length >= 30) {
      const w = buf.readUInt16LE(26) & 0x3fff;
      const h = buf.readUInt16LE(28) & 0x3fff;
      if (w > 0 && h > 0) return { width: w, height: h };
    }
  }

  if (String(mimeType || '').includes('svg')) return { width: 800, height: 600 };
  return { width: 640, height: 420 };
}

/* ======================== Escaping & Entity Helpers ======================== */

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeXml(str) {
  return String(str || '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/gi, '&');
}

function isSafeUrl(rawUrl, allowDataImage = false) {
  const u = String(rawUrl || '').trim();
  if (!u) return false;
  if (u.startsWith('/') || u.startsWith('./') || u.startsWith('../') || u.startsWith('#')) return true;
  if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u)) return true;
  if (allowDataImage && /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,/i.test(u)) return true;
  if (/^(javascript|vbscript|data):/i.test(u)) return false;
  return false;
}

/* ======================== Lightweight HTML / OriginOS vnote-* Parser ======================== */

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);
const SKIP_SUBTREE_TAGS = new Set(['script', 'style', 'svg', 'noscript', 'layout_height']);

function parseAttributes(attrText) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function tokenizeHtml(html) {
  const tokens = [];
  const src = String(html || '');
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      if (i < src.length) tokens.push({ type: 'text', value: src.slice(i) });
      break;
    }
    if (lt > i) {
      tokens.push({ type: 'text', value: src.slice(i, lt) });
    }
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    const gt = src.indexOf('>', lt + 1);
    if (gt === -1) {
      tokens.push({ type: 'text', value: src.slice(lt) });
      break;
    }
    const rawTag = src.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!rawTag) continue;
    if (rawTag.startsWith('!')) continue;
    if (rawTag.startsWith('?')) continue;

    if (rawTag.startsWith('/')) {
      const tagName = rawTag.slice(1).trim().split(/\s+/)[0].toLowerCase();
      if (tagName) tokens.push({ type: 'close', tag: tagName });
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const match = body.match(/^([a-zA-Z][a-zA-Z0-9_-]*)([\s\S]*)$/);
    if (!match) {
      tokens.push({ type: 'text', value: `<${rawTag}>` });
      continue;
    }
    const tag = match[1].toLowerCase();
    const attrs = parseAttributes(match[2] || '');
    tokens.push({
      type: 'open',
      tag,
      attrs,
      selfClosing: selfClosing || VOID_TAGS.has(tag),
    });
  }
  return tokens;
}

function buildHtmlTree(html) {
  const root = { type: 'root', tag: 'root', attrs: {}, children: [] };
  const stack = [root];
  const tokens = tokenizeHtml(html);

  for (const tok of tokens) {
    const top = stack[stack.length - 1];
    if (tok.type === 'text') {
      top.children.push({ type: 'text', value: decodeHtmlEntities(tok.value) });
    } else if (tok.type === 'open') {
      const node = { type: 'element', tag: tok.tag, attrs: tok.attrs, children: [] };
      top.children.push(node);
      if (!tok.selfClosing) {
        stack.push(node);
      }
    } else if (tok.type === 'close') {
      for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
        if (stack[idx].tag === tok.tag) {
          stack.length = idx;
          break;
        }
      }
    }
  }
  return root;
}

function extractGuidFromFilename(filename = '') {
  const m = String(filename || '').match(/guid\(([^)]+)\)/i);
  return m && m[1] ? m[1] : '';
}

function parseColorFromStyle(styleStr = '') {
  const m = String(styleStr || '').match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
  return m ? m[1].trim() : '';
}

function parseAlignFromStyle(styleStr = '') {
  const m = String(styleStr || '').match(/text-align\s*:\s*(left|center|right|justify)/i);
  return m ? m[1].toLowerCase() : 'left';
}

function getPlainTextFromNode(node) {
  if (!node) return '';
  if (node.type === 'text') return node.value || '';
  if (node.type === 'element') {
    if (SKIP_SUBTREE_TAGS.has(node.tag)) return '';
    if (node.tag === 'br') return '\n';
    return (node.children || []).map(getPlainTextFromNode).join('');
  }
  return (node.children || []).map(getPlainTextFromNode).join('');
}

function defaultInlineStyle() {
  return {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    code: false,
    highlight: false,
    vcolor: '',
    href: '',
  };
}

function mergeRuns(runs) {
  const out = [];
  for (const r of runs) {
    if (!r) continue;
    if (r.isBreak) {
      out.push(r);
      continue;
    }
    if (!r.text) continue;
    const prev = out[out.length - 1];
    if (
      prev && !prev.isBreak &&
      prev.bold === r.bold &&
      prev.italic === r.italic &&
      prev.underline === r.underline &&
      prev.strike === r.strike &&
      prev.code === r.code &&
      prev.highlight === r.highlight &&
      prev.vcolor === r.vcolor &&
      prev.href === r.href
    ) {
      prev.text += r.text;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

function collectInlineRuns(nodes, style = defaultInlineStyle(), symbolCounters = null) {
  const runs = [];
  const counters = symbolCounters || { angle: 0, slash: 0, period: 0, frame: 0 };

  for (const node of nodes || []) {
    if (node.type === 'text') {
      const text = String(node.value || '').replace(/\u200B/g, '');
      if (text) runs.push({ ...style, text });
      continue;
    }
    if (node.type !== 'element') continue;
    const tag = node.tag;
    if (SKIP_SUBTREE_TAGS.has(tag)) continue;

    if (tag === 'vnote-font') continue; // decorative SVG delimiter wrapper
    if (tag === 'vnote-symbol') {
      const symType = String(node.attrs.type || 'solid').toLowerCase();
      let symText = '● ';
      if (symType === 'arrow') symText = '➜ ';
      else if (symType === 'frame' || symType === 'period') {
        counters[symType] = (counters[symType] || 0) + 1;
        symText = `${String(counters[symType]).padStart(2, '0')}. `;
      } else if (symType === 'angle' || symType === 'slash') {
        counters[symType] = (counters[symType] || 0) + 1;
        symText = `${String.fromCharCode(97 + ((counters[symType] - 1) % 26))}. `;
      }
      runs.push({ ...style, text: symText, bold: true });
      continue;
    }
    if (tag === 'br') {
      runs.push({ isBreak: true, text: '\n' });
      continue;
    }
    if (tag === 'img') {
      const alt = node.attrs.alt || node.attrs['data-note-img-name'] || '图片';
      const src = node.attrs.src || node.attrs['data-note-img-src'] || '';
      if (src) {
        runs.push({ isImage: true, src, alt, filename: node.attrs['data-note-img-name'] || alt, guid: '' });
      }
      continue;
    }

    const next = { ...style };
    if (tag === 'strong' || tag === 'b') next.bold = true;
    else if (tag === 'em' || tag === 'i') next.italic = true;
    else if (tag === 'u' || tag === 'vnote-underline') next.underline = true;
    else if (tag === 's' || tag === 'del' || tag === 'strike') next.strike = true;
    else if (tag === 'code') next.code = true;
    else if (tag === 'vnote-mark' || tag === 'mark') next.highlight = true;
    else if (tag === 'a' && node.attrs.href) next.href = node.attrs.href;

    if (node.attrs.vcolor && tag !== 'vnote-mark' && tag !== 'vnote-underline') {
      next.vcolor = node.attrs.vcolor;
    } else if (node.attrs.style) {
      const sc = parseColorFromStyle(node.attrs.style);
      if (sc && !next.vcolor) next.vcolor = sc;
      if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(node.attrs.style)) next.bold = true;
      if (/font-style\s*:\s*italic/i.test(node.attrs.style)) next.italic = true;
      if (/text-decoration[^;]*line-through/i.test(node.attrs.style)) next.strike = true;
      if (/text-decoration[^;]*underline/i.test(node.attrs.style)) next.underline = true;
    }

    runs.push(...collectInlineRuns(node.children, next, counters));
  }
  return mergeRuns(runs);
}

function splitRunsWithInlineImages(runs, align = 'left') {
  const blocks = [];
  let buf = [];
  const flush = () => {
    const cleaned = mergeRuns(buf);
    buf = [];
    if (cleaned.length) {
      const hasContent = cleaned.some((r) => (r.isBreak ? false : String(r.text || '').trim().length > 0));
      if (hasContent) blocks.push({ type: 'paragraph', align, runs: cleaned });
    }
  };
  for (const r of runs) {
    if (r && r.isImage) {
      flush();
      blocks.push({
        type: 'image',
        guid: r.guid || '',
        filename: r.filename || r.alt || '',
        src: r.src || '',
        alt: r.alt || '',
        mediaType: 'image',
      });
    } else {
      buf.push(r);
    }
  }
  flush();
  return blocks;
}

function parseListNode(node, ordered) {
  const items = [];
  for (const ch of node.children || []) {
    if (ch.type !== 'element' || ch.tag !== 'li') continue;
    const inlineNodes = [];
    const childLists = [];
    for (const liCh of ch.children || []) {
      if (liCh.type === 'element' && (liCh.tag === 'ul' || liCh.tag === 'ol')) {
        childLists.push(parseListNode(liCh, liCh.tag === 'ol'));
      } else {
        inlineNodes.push(liCh);
      }
    }
    const runs = collectInlineRuns(inlineNodes).filter((r) => !r.isImage);
    items.push({ runs, children: childLists });
  }
  return { type: 'list', ordered: Boolean(ordered), items };
}

function parseTableNode(node) {
  const rows = [];
  const collectRows = (container) => {
    for (const ch of container.children || []) {
      if (ch.type !== 'element') continue;
      if (ch.tag === 'thead' || ch.tag === 'tbody' || ch.tag === 'tfoot') {
        collectRows(ch);
      } else if (ch.tag === 'tr' || ch.tag === 'table-tr') {
        const cells = [];
        for (const c of ch.children || []) {
          if (c.type !== 'element') continue;
          if (c.tag === 'td' || c.tag === 'th' || c.tag === 'table-td') {
            cells.push({
              header: c.tag === 'th' || c.attrs.header === 'true',
              runs: collectInlineRuns(c.children),
            });
          }
        }
        if (cells.length) rows.push({ cells });
      }
    }
  };
  collectRows(node);
  return rows.length ? { type: 'table', rows } : null;
}

function parseNodeListToBlocks(nodes, symbolCounters = { angle: 0, slash: 0, period: 0, frame: 0 }) {
  const blocks = [];
  let pendingInline = [];

  const flushInline = () => {
    if (!pendingInline.length) return;
    const runs = collectInlineRuns(pendingInline, defaultInlineStyle(), symbolCounters);
    pendingInline = [];
    blocks.push(...splitRunsWithInlineImages(runs, 'left'));
  };

  for (const node of nodes || []) {
    if (node.type === 'text') {
      if (String(node.value || '').replace(/\u200B/g, '').trim()) {
        pendingInline.push(node);
      } else if (pendingInline.length) {
        pendingInline.push(node);
      }
      continue;
    }
    if (node.type !== 'element') continue;
    const tag = node.tag;
    if (SKIP_SUBTREE_TAGS.has(tag)) continue;

    // Heading
    const hMatch = tag.match(/^h([1-6])$/);
    if (hMatch || tag === 'vnote-heading') {
      flushInline();
      const level = hMatch
        ? Number(hMatch[1])
        : Math.max(1, Math.min(6, Number(node.attrs.level || node.attrs.type || 1) || 1));
      const runs = collectInlineRuns(node.children, defaultInlineStyle(), symbolCounters).filter((r) => !r.isImage);
      if (runs.length) blocks.push({ type: 'heading', level, runs });
      continue;
    }

    // Paragraph / div
    if (tag === 'p' || tag === 'div') {
      flushInline();
      const hasBlockChild = (node.children || []).some((ch) => (
        ch.type === 'element' && /^(p|div|h[1-6]|vnote-heading|vnote-todo|vnote-divider|vnote-image|vnote-audio|vnote-audio2|vnote-doc|vnote-share|vnote-layout|vnote-table|table|ul|ol|blockquote|pre|hr)$/i.test(ch.tag)
      ));
      if (hasBlockChild) {
        blocks.push(...parseNodeListToBlocks(node.children, symbolCounters));
      } else {
        const align = parseAlignFromStyle(node.attrs.style || '');
        const runs = collectInlineRuns(node.children, defaultInlineStyle(), symbolCounters);
        blocks.push(...splitRunsWithInlineImages(runs, align));
      }
      continue;
    }

    // Todo
    if (tag === 'vnote-todo') {
      flushInline();
      const items = [];
      for (const ch of node.children || []) {
        if (ch.type === 'element' && ch.tag === 'todo-item') {
          const done = String(ch.attrs.done || '').toLowerCase() === 'true' || ch.attrs.done === '1';
          const runs = collectInlineRuns(ch.children, defaultInlineStyle(), symbolCounters).filter((r) => !r.isImage);
          items.push({ done, runs });
        }
      }
      if (items.length) blocks.push({ type: 'todo', items });
      continue;
    }
    if (tag === 'todo-item') {
      flushInline();
      const done = String(node.attrs.done || '').toLowerCase() === 'true' || node.attrs.done === '1';
      const runs = collectInlineRuns(node.children, defaultInlineStyle(), symbolCounters).filter((r) => !r.isImage);
      blocks.push({ type: 'todo', items: [{ done, runs }] });
      continue;
    }

    // Divider
    if (tag === 'vnote-divider' || tag === 'hr') {
      flushInline();
      const rawText = node.attrs.text;
      const label = rawText && rawText !== 'null' ? rawText : '';
      blocks.push({ type: 'divider', label });
      continue;
    }

    // Lists
    if (tag === 'ul' || tag === 'ol') {
      flushInline();
      const list = parseListNode(node, tag === 'ol');
      if (list.items.length) blocks.push(list);
      continue;
    }

    // Blockquote
    if (tag === 'blockquote') {
      flushInline();
      const inner = parseNodeListToBlocks(node.children, symbolCounters);
      if (inner.length) blocks.push({ type: 'blockquote', blocks: inner });
      continue;
    }

    // Code block
    if (tag === 'pre') {
      flushInline();
      const codeChild = (node.children || []).find((c) => c.type === 'element' && c.tag === 'code');
      const lang = codeChild
        ? (codeChild.attrs['data-lang'] || (String(codeChild.attrs.class || '').match(/language-([\w-]+)/i) || [])[1] || '')
        : (node.attrs['data-lang'] || '');
      const text = getPlainTextFromNode(codeChild || node).replace(/\r\n/g, '\n');
      blocks.push({ type: 'code', lang, text });
      continue;
    }

    // Table / vnote-table
    if (tag === 'table' || tag === 'vnote-table') {
      flushInline();
      const tbl = parseTableNode(node);
      if (tbl) blocks.push(tbl);
      continue;
    }

    // Layout template
    if (tag === 'vnote-layout') {
      flushInline();
      const inner = [];
      for (const ch of node.children || []) {
        if (ch.type !== 'element') continue;
        if (ch.tag === 'layout_height') continue;
        const runs = collectInlineRuns(ch.children, defaultInlineStyle(), symbolCounters).filter((r) => !r.isImage);
        if (!runs.length || !runs.some((r) => String(r.text || '').trim())) continue;
        if (ch.tag === 'layout-title') {
          inner.push({ type: 'heading', level: 3, runs });
        } else {
          inner.push({ type: 'paragraph', align: 'left', runs });
        }
      }
      if (inner.length) blocks.push({ type: 'blockquote', blocks: inner });
      continue;
    }

    // OriginOS Image
    if (tag === 'vnote-image') {
      flushInline();
      const filename = String(node.attrs.filename || '').trim();
      const guid = String(node.attrs.guid || extractGuidFromFilename(filename) || '').trim();
      const mediaType = String(node.attrs.type || '').toLowerCase();
      blocks.push({
        type: 'image',
        guid,
        filename,
        src: node.attrs.src || '',
        alt: filename || (mediaType === 'tuya' ? '涂鸦' : '图片'),
        mediaType: mediaType || 'image',
      });
      continue;
    }

    // Attachments
    if (tag === 'vnote-audio2' || tag === 'vnote-audio') {
      flushInline();
      const filename = String(node.attrs.filename || '').trim();
      const guid = String(node.attrs.guid || extractGuidFromFilename(filename) || '').trim();
      blocks.push({
        type: 'attachment',
        kind: 'audio',
        guid,
        filename,
        name: node.attrs.name || filename || '音频附件',
        src: node.attrs.src || '',
      });
      continue;
    }
    if (tag === 'vnote-doc') {
      flushInline();
      const filename = String(node.attrs.filename || '').trim();
      const guid = String(node.attrs.guid || extractGuidFromFilename(filename) || '').trim();
      blocks.push({
        type: 'attachment',
        kind: 'doc',
        guid,
        filename,
        name: node.attrs.name || filename || '文档附件',
        src: node.attrs.src || '',
      });
      continue;
    }
    if (tag === 'vnote-share') {
      flushInline();
      blocks.push({
        type: 'attachment',
        kind: 'share',
        guid: node.attrs.guid || '',
        filename: '',
        name: getPlainTextFromNode(node).trim() || '原子阅读分享',
        src: node.attrs.href || '',
      });
      continue;
    }
    if (tag === 'vnote-hdw') {
      flushInline();
      blocks.push({
        type: 'attachment',
        kind: 'hdw',
        guid: node.attrs.guid || '',
        filename: node.attrs.filename || '',
        name: '手写笔迹页面',
        src: '',
      });
      continue;
    }

    if (tag === 'img') {
      flushInline();
      blocks.push({
        type: 'image',
        guid: '',
        filename: node.attrs['data-note-img-name'] || node.attrs.alt || '',
        src: node.attrs.src || node.attrs['data-note-img-src'] || '',
        alt: node.attrs.alt || node.attrs['data-note-img-name'] || '图片',
        mediaType: 'image',
      });
      continue;
    }

    if (tag === 'video') {
      flushInline();
      blocks.push({
        type: 'attachment',
        kind: 'video',
        guid: '',
        filename: node.attrs.title || '',
        name: node.attrs.title || '视频附件',
        src: node.attrs.src || '',
      });
      continue;
    }

    pendingInline.push(node);
  }

  flushInline();
  return blocks;
}

function parseVnoteHtmlToBlocks(html = '') {
  const raw = String(html || '');
  if (!raw.trim()) return [];
  if (!/<[a-z][\s\S]*>/i.test(raw)) {
    return raw
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => ({
        type: 'paragraph',
        align: 'left',
        runs: [{ ...defaultInlineStyle(), text: line }],
      }));
  }
  const tree = buildHtmlTree(raw);
  return parseNodeListToBlocks(tree.children);
}

/* ======================== OriginOS HTML → Markdown ======================== */

function renderRunsToMarkdown(runs = [], { inTable = false } = {}) {
  let out = '';
  for (const r of runs) {
    if (!r) continue;
    if (r.isBreak) {
      out += inTable ? ' ' : '\n';
      continue;
    }
    let text = String(r.text || '');
    if (!text) continue;
    if (inTable) {
      text = text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    }
    if (r.code) {
      const fence = text.includes('`') ? '``' : '`';
      out += `${fence}${text}${fence}`;
      continue;
    }

    const lead = text.match(/^\s*/)[0];
    const trail = text.match(/\s*$/)[0];
    const core = text.slice(lead.length, text.length - trail.length);
    if (!core) {
      out += text;
      continue;
    }

    let wrapped = core;
    if (r.bold && r.italic) wrapped = `***${wrapped}***`;
    else if (r.bold) wrapped = `**${wrapped}**`;
    else if (r.italic) wrapped = `*${wrapped}*`;
    if (r.strike) wrapped = `~~${wrapped}~~`;
    if (r.highlight) wrapped = `==${wrapped}==`;
    if (r.underline && !r.href) wrapped = `<u>${wrapped}</u>`;
    if (r.href && isSafeUrl(r.href, false)) wrapped = `[${wrapped}](${r.href})`;
    out += `${lead}${wrapped}${trail}`;
  }
  return out;
}

function renderListToMarkdown(listBlock, depth = 0) {
  const indent = '  '.repeat(depth);
  const lines = [];
  (listBlock.items || []).forEach((item, idx) => {
    const marker = listBlock.ordered ? `${idx + 1}. ` : '- ';
    const text = renderRunsToMarkdown(item.runs || []).trim();
    lines.push(`${indent}${marker}${text}`);
    for (const child of item.children || []) {
      lines.push(renderListToMarkdown(child, depth + 1));
    }
  });
  return lines.join('\n');
}

function renderBlockToMarkdown(block, opts, attachments) {
  if (!block) return '';
  switch (block.type) {
    case 'heading': {
      const level = Math.max(1, Math.min(6, Number(block.level) || 1));
      const text = renderRunsToMarkdown(block.runs).trim();
      return text ? `${'#'.repeat(level)} ${text}` : '';
    }
    case 'paragraph': {
      return renderRunsToMarkdown(block.runs).replace(/\n+$/g, '').trimEnd();
    }
    case 'todo': {
      return (block.items || [])
        .map((it) => `- [${it.done ? 'x' : ' '}] ${renderRunsToMarkdown(it.runs).trim()}`)
        .join('\n');
    }
    case 'divider': {
      return block.label ? `---\n\n*${block.label}*` : '---';
    }
    case 'list': {
      return renderListToMarkdown(block, 0);
    }
    case 'blockquote': {
      const inner = (block.blocks || [])
        .map((b) => renderBlockToMarkdown(b, opts, attachments))
        .filter(Boolean)
        .join('\n\n');
      if (!inner) return '';
      return inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
    }
    case 'code': {
      const lang = String(block.lang || '').replace(/[^a-zA-Z0-9_+-]/g, '');
      const text = String(block.text || '').replace(/\n$/, '');
      const fence = text.includes('```') ? '````' : '```';
      return `${fence}${lang}\n${text}\n${fence}`;
    }
    case 'table': {
      const rows = block.rows || [];
      if (!rows.length) return '';
      const colCount = Math.max(...rows.map((r) => (r.cells || []).length), 1);
      const formatRow = (r) => {
        const vals = [];
        for (let i = 0; i < colCount; i += 1) {
          const cell = r.cells[i];
          vals.push(cell ? renderRunsToMarkdown(cell.runs, { inTable: true }).trim() : '');
        }
        return `| ${vals.join(' | ')} |`;
      };
      const sep = `| ${Array(colCount).fill('---').join(' | ')} |`;
      const out = [formatRow(rows[0]), sep];
      for (let i = 1; i < rows.length; i += 1) {
        out.push(formatRow(rows[i]));
      }
      return out.join('\n');
    }
    case 'image': {
      const custom = typeof opts.resolveAttachment === 'function' ? opts.resolveAttachment(block) : null;
      const alt = String((custom && custom.alt) || block.alt || block.filename || '图片').replace(/[\[\]]/g, '');
      const url = (custom && custom.mdPath) || block.src || block.filename || block.guid || '';
      attachments.push({
        type: 'image',
        guid: block.guid || '',
        filename: block.filename || '',
        src: block.src || '',
        alt,
        mdPath: url,
      });
      const safeMdUrl = url && /[\s()]/.test(url) ? `<${url}>` : url;
      return safeMdUrl ? `![${alt}](${safeMdUrl})` : `[图片: ${alt}]`;
    }
    case 'attachment': {
      const custom = typeof opts.resolveAttachment === 'function' ? opts.resolveAttachment(block) : null;
      const label = String((custom && custom.name) || block.name || block.filename || block.kind || '附件');
      const url = (custom && custom.mdPath) || block.src || '';
      if (block.kind !== 'share' && block.kind !== 'hdw') {
        attachments.push({
          type: block.kind,
          guid: block.guid || '',
          filename: block.filename || '',
          src: block.src || '',
          name: label,
          mdPath: url,
        });
      }
      const iconMap = { audio: '🎵', doc: '📄', video: '🎬', share: '🔗', hdw: '✍️' };
      const prefix = iconMap[block.kind] || '📎';
      return url ? `${prefix} [${label}](${url})` : `${prefix} ${label}`;
    }
    default:
      return '';
  }
}

function vnoteHtmlToMarkdown(html = '', opts = {}) {
  const blocks = parseVnoteHtmlToBlocks(html);
  const attachments = [];
  const parts = [];
  if (opts.includeTitle && opts.title && String(opts.title).trim()) {
    parts.push(`# ${String(opts.title).trim()}`);
  }
  for (const b of blocks) {
    const md = renderBlockToMarkdown(b, opts, attachments);
    if (md) parts.push(md);
  }
  return {
    markdown: parts.join('\n\n').trim() + (parts.length ? '\n' : ''),
    attachments,
  };
}

/* ======================== Markdown → OriginOS HTML ======================== */

function renderMarkdownInline(text = '') {
  // Store protected tokens (inline code, safe <u> tags, links, images)
  const tokens = [];
  const stash = (html) => {
    const key = `\u0000MDTOK${tokens.length}\u0000`;
    tokens.push(html);
    return key;
  };

  let s = String(text || '');

  // 1) Fenced inline code `...`
  s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // 2) Allow safe <u>...</u> from exported Markdown
  s = s.replace(/<u>([\s\S]*?)<\/u>/gi, (_, inner) => stash(`<u>${renderMarkdownInline(inner)}</u>`));

  // 3) Escape all remaining raw HTML (XSS protection)
  s = escapeHtml(s);

  // 4) Images ![alt](url)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (m, alt, url) => {
    const decodedUrl = decodeHtmlEntities(url);
    if (!isSafeUrl(decodedUrl, true)) return escapeHtml(alt || '');
    const safeSrc = escapeHtml(decodedUrl);
    const safeAlt = alt || '图片';
    return stash(`<img src="${safeSrc}" alt="${safeAlt}" data-note-img-src="${safeSrc}" data-note-img-name="${safeAlt}" style="max-width:100%;border-radius:10px;" />`);
  });

  // 5) Links [text](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (m, label, url) => {
    const decodedUrl = decodeHtmlEntities(url);
    if (!isSafeUrl(decodedUrl, false)) return label;
    return stash(`<a href="${escapeHtml(decodedUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  });

  // 6) Bold+Italic, Bold, Italic, Strike, Highlight (==...== -> <vnote-mark>)
  s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  s = s.replace(/==([^=\n]+)==/g, '<vnote-mark type="1" vcolor="yellow">$1</vnote-mark>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');

  // 7) Restore tokens
  s = s.replace(/\u0000MDTOK(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || '');
  return s;
}

function isTableSeparatorLine(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function splitMarkdownTableRow(line) {
  let s = String(line || '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function markdownToVnoteHtml(markdown = '') {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = line.match(/^(\s*)(```+|~~~+)\s*([a-zA-Z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      const fence = fenceMatch[2];
      const lang = fenceMatch[3] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const langAttr = lang ? ` data-lang="${escapeHtml(lang)}" class="language-${escapeHtml(lang)}"` : '';
      out.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      out.push('<vnote-divider size="1" text="null" type="line" vcolor="black"></vnote-divider>');
      i += 1;
      continue;
    }

    // ATX Heading
    const hMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (hMatch) {
      const level = hMatch[1].length;
      out.push(`<h${level}>${renderMarkdownInline(hMatch[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headCells = splitMarkdownTableRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        bodyRows.push(splitMarkdownTableRow(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headCells.map((c) => `<th>${renderMarkdownInline(c)}</th>`).join('')}</tr></thead>`;
      const tbody = bodyRows.length
        ? `<tbody>${bodyRows.map((r) => `<tr>${headCells.map((_, ci) => `<td>${renderMarkdownInline(r[ci] || '')}</td>`).join('')}</tr>`).join('')}</tbody>`
        : '';
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${markdownToVnoteHtml(quoteLines.join('\n'))}</blockquote>`);
      continue;
    }

    // Todo list
    if (/^\s*[-*+]\s+\[([ xX])\]\s+/.test(line)) {
      const todoItems = [];
      while (i < lines.length) {
        const tm = lines[i].match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
        if (!tm) break;
        const done = tm[1].toLowerCase() === 'x';
        todoItems.push(`<todo-item done="${done}"><span style="font-size:16px;">${renderMarkdownInline(tm[2])}</span></todo-item>`);
        i += 1;
      }
      out.push(`<vnote-todo>${todoItems.join('')}</vnote-todo>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const liItems = [];
      while (i < lines.length) {
        if (/^\s*[-*+]\s+\[([ xX])\]\s+/.test(lines[i])) break;
        const lm = lines[i].match(/^\s*[-*+]\s+(.*)$/);
        if (!lm) break;
        liItems.push(`<li>${renderMarkdownInline(lm[1])}</li>`);
        i += 1;
      }
      out.push(`<ul>${liItems.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const liItems = [];
      while (i < lines.length) {
        const lm = lines[i].match(/^\s*\d+[.)]\s+(.*)$/);
        if (!lm) break;
        liItems.push(`<li>${renderMarkdownInline(lm[1])}</li>`);
        i += 1;
      }
      out.push(`<ol>${liItems.join('')}</ol>`);
      continue;
    }

    // Normal paragraph (consume consecutive plain lines)
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i];
      if (!cur.trim()) break;
      if (
        /^(#{1,6})\s+/.test(cur) ||
        /^(\s*)(```+|~~~+)/.test(cur) ||
        /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(cur) ||
        /^\s*>\s?/.test(cur) ||
        /^\s*[-*+]\s+/.test(cur) ||
        /^\s*\d+[.)]\s+/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    const inner = paraLines.map((l) => renderMarkdownInline(l)).join('<br>');
    out.push(`<p style="text-align:left;"><span style="font-size:16px;">${inner}</span></p>`);
  }

  return out.join('');
}

/* ======================== OriginOS HTML → Plain Text ======================== */

function runsToPlainText(runs = []) {
  return (runs || []).map((r) => (r.isBreak ? '\n' : (r.text || ''))).join('');
}

function listToPlainText(listBlock, depth = 0) {
  const indent = '  '.repeat(depth);
  const lines = [];
  (listBlock.items || []).forEach((it, idx) => {
    const prefix = listBlock.ordered ? `${idx + 1}. ` : '• ';
    lines.push(`${indent}${prefix}${runsToPlainText(it.runs).trim()}`);
    for (const child of it.children || []) {
      lines.push(listToPlainText(child, depth + 1));
    }
  });
  return lines.join('\n');
}

function blockToPlainText(block) {
  if (!block) return '';
  switch (block.type) {
    case 'heading':
      return runsToPlainText(block.runs).trim();
    case 'paragraph':
      return runsToPlainText(block.runs).replace(/\n+$/g, '').trimEnd();
    case 'todo':
      return (block.items || []).map((it) => `[${it.done ? 'x' : ' '}] ${runsToPlainText(it.runs).trim()}`).join('\n');
    case 'divider':
      return block.label ? `-------- ${block.label} --------` : '------------------------';
    case 'list':
      return listToPlainText(block, 0);
    case 'blockquote':
      return (block.blocks || [])
        .map(blockToPlainText)
        .filter(Boolean)
        .join('\n')
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n');
    case 'code':
      return String(block.text || '').replace(/\n$/, '');
    case 'table':
      return (block.rows || [])
        .map((r) => (r.cells || []).map((c) => runsToPlainText(c.runs).trim().replace(/\n/g, ' ')).join('\t'))
        .join('\n');
    case 'image':
      return `[图片: ${block.alt || block.filename || '图片'}]`;
    case 'attachment': {
      const labelMap = { audio: '音频', doc: '文档', video: '视频', share: '分享', hdw: '手写笔迹' };
      return `[${labelMap[block.kind] || '附件'}: ${block.name || block.filename || ''}]`;
    }
    default:
      return '';
  }
}

function vnoteHtmlToPlainText(html = '', opts = {}) {
  const includeTitle = opts.includeTitle !== false;
  const blocks = parseVnoteHtmlToBlocks(html);
  const parts = [];
  if (includeTitle && opts.title && String(opts.title).trim()) {
    parts.push(String(opts.title).trim());
  }
  for (const b of blocks) {
    const txt = blockToPlainText(b);
    if (txt) parts.push(txt);
  }
  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim() + (parts.length ? '\n' : '');
}

/* ======================== Word (.docx) OOXML Builder ======================== */

const VCOLOR_TO_HEX = {
  black: '1F2328',
  gray: '656D76',
  lightgray: '8C959F',
  red: 'D93025',
  orange: 'E37400',
  yellow: 'C28200',
  green: '1E8E3E',
  blue: '1A73E8',
  darkblue: '162266',
};

function resolveWordColorHex(vc = '') {
  const raw = String(vc || '').trim();
  if (!raw) return '';
  if (VCOLOR_TO_HEX[raw.toLowerCase()]) return VCOLOR_TO_HEX[raw.toLowerCase()];
  const hex = raw.match(/^#?([0-9a-f]{6})$/i);
  if (hex) return hex[1].toUpperCase();
  const hex3 = raw.match(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if (hex3) return `${hex3[1]}${hex3[1]}${hex3[2]}${hex3[2]}${hex3[3]}${hex3[3]}`.toUpperCase();
  const rgb = raw.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
  if (rgb) {
    return [rgb[1], rgb[2], rgb[3]]
      .map((v) => Math.max(0, Math.min(255, Number(v))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  }
  return '';
}

function buildWordRunXml(run, overrideProps = {}) {
  if (!run) return '';
  if (run.isBreak) return '<w:r><w:br/></w:r>';
  const text = String(run.text || '');
  if (!text) return '';

  const rPr = [];
  const bold = overrideProps.bold || run.bold;
  const italic = overrideProps.italic || run.italic;
  const strike = overrideProps.strike || run.strike;
  const underline = overrideProps.underline || run.underline;
  const code = overrideProps.code || run.code;
  const colorHex = overrideProps.color || resolveWordColorHex(run.vcolor) || (run.href ? '1A73E8' : '');

  if (code) {
    rPr.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="Microsoft YaHei"/>');
    rPr.push('<w:sz w:val="20"/><w:szCs w:val="20"/>');
    rPr.push('<w:shd w:val="clear" w:color="auto" w:fill="F1F3F5"/>');
  }
  if (bold) rPr.push('<w:b/>');
  if (italic) rPr.push('<w:i/>');
  if (strike) rPr.push('<w:strike/>');
  if (underline || run.href) rPr.push('<w:u w:val="single"/>');
  if (colorHex) rPr.push(`<w:color w:val="${colorHex}"/>`);
  if (run.highlight && !code) rPr.push('<w:shd w:val="clear" w:color="auto" w:fill="FFF3A8"/>');
  if (overrideProps.sizeHalfPt) {
    rPr.push(`<w:sz w:val="${overrideProps.sizeHalfPt}"/><w:szCs w:val="${overrideProps.sizeHalfPt}"/>`);
  }

  const rPrXml = rPr.length ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
  const parts = text.split('\n');
  return parts.map((part, idx) => {
    const br = idx > 0 ? '<w:br/>' : '';
    const t = `<w:t xml:space="preserve">${escapeXml(part)}</w:t>`;
    return `<w:r>${rPrXml}${br}${t}</w:r>`;
  }).join('');
}

function buildWordImageParagraphXml(rId, docPrId, widthPx, heightPx, altText = 'image') {
  const maxWidthEmu = 5400000; // ~15 cm
  const maxHeightEmu = 7600000; // ~21 cm
  const pxToEmu = 9525;
  let cx = Math.max(1, Number(widthPx) || 640) * pxToEmu;
  let cy = Math.max(1, Number(heightPx) || 420) * pxToEmu;
  if (cx > maxWidthEmu) {
    const ratio = maxWidthEmu / cx;
    cx = Math.round(cx * ratio);
    cy = Math.round(cy * ratio);
  }
  if (cy > maxHeightEmu) {
    const ratio = maxHeightEmu / cy;
    cx = Math.round(cx * ratio);
    cy = Math.round(cy * ratio);
  }
  const name = escapeXml(altText || `image-${docPrId}`);
  return (
    `<w:p><w:pPr><w:spacing w:before="80" w:after="120"/><w:jc w:val="center"/></w:pPr>` +
    `<w:r><w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:docPr id="${docPrId}" name="${name}" descr="${name}"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic>` +
    `</wp:inline></w:drawing></w:r></w:p>`
  );
}

function findMatchingImage(block, imageEntries = [], usedSet = new Set()) {
  for (let i = 0; i < imageEntries.length; i += 1) {
    if (usedSet.has(i)) continue;
    const item = imageEntries[i];
    if (!item || !Buffer.isBuffer(item.buffer) || item.buffer.length === 0) continue;
    if (block.guid && item.guid && String(item.guid) === String(block.guid)) {
      usedSet.add(i);
      return item;
    }
    if (block.filename && item.filename && String(item.filename) === String(block.filename)) {
      usedSet.add(i);
      return item;
    }
    if (block.src && item.src && String(item.src) === String(block.src)) {
      usedSet.add(i);
      return item;
    }
  }
  return null;
}

function buildDocxStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei" w:cs="Calibri"/>
        <w:sz w:val="22"/><w:szCs w:val="22"/>
        <w:color w:val="1F2328"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:spacing w:after="100" w:line="320" w:lineRule="auto"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/><w:color w:val="111827"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/><w:color w:val="1F2937"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/><w:color w:val="1F2937"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="120" w:after="60"/><w:outlineLvl w:val="3"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/><w:color w:val="374151"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading5">
    <w:name w:val="heading 5"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="100" w:after="60"/><w:outlineLvl w:val="4"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="22"/><w:szCs w:val="22"/><w:color w:val="4B5563"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading6">
    <w:name w:val="heading 6"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="80" w:after="40"/><w:outlineLvl w:val="5"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="20"/><w:szCs w:val="20"/><w:color w:val="6B7280"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Quote">
    <w:name w:val="Quote"/><w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="3B82F6"/></w:pBdr>
      <w:shd w:val="clear" w:color="auto" w:fill="F3F6FA"/>
      <w:ind w:left="300" w:right="160"/>
      <w:spacing w:before="80" w:after="80"/>
    </w:pPr>
    <w:rPr><w:color w:val="4B5563"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="CodeBlock">
    <w:name w:val="CodeBlock"/><w:basedOn w:val="Normal"/>
    <w:pPr>
      <w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>
      <w:pBdr>
        <w:top w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/>
        <w:left w:val="single" w:sz="4" w:space="8" w:color="CBD5E1"/>
        <w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/>
        <w:right w:val="single" w:sz="4" w:space="8" w:color="CBD5E1"/>
      </w:pBdr>
      <w:spacing w:before="60" w:after="60" w:line="260" w:lineRule="auto"/>
    </w:pPr>
    <w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="Microsoft YaHei"/><w:sz w:val="19"/><w:szCs w:val="19"/><w:color w:val="0F172A"/></w:rPr>
  </w:style>
</w:styles>`;
}

function buildNoteDocxBuffer({ title = '', html = '', updatedAt = '', images = [] } = {}) {
  const blocks = parseVnoteHtmlToBlocks(html);
  const bodyParts = [];
  const mediaFiles = [];
  const rels = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
  ];
  const extTypes = new Map();
  let nextRelId = 2;
  let nextImgIdx = 1;
  const usedImageIndices = new Set();

  const registerImage = (imgEntry, altText) => {
    const ext = guessImageExtFromMime(imgEntry.mimeType, imgEntry.filename || altText);
    const mime = imgEntry.mimeType || (ext === 'jpg' ? 'image/jpeg' : `image/${ext}`);
    extTypes.set(ext, mime);
    const mediaPath = `word/media/image${nextImgIdx}.${ext}`;
    const target = `media/image${nextImgIdx}.${ext}`;
    const rId = `rId${nextRelId}`;
    const docPrId = nextImgIdx;
    nextRelId += 1;
    nextImgIdx += 1;
    mediaFiles.push({ name: mediaPath, data: imgEntry.buffer, compress: false });
    rels.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}"/>`);
    const dims = readImageDimensions(imgEntry.buffer, mime);
    return buildWordImageParagraphXml(rId, docPrId, dims.width, dims.height, altText);
  };

  if (title && String(title).trim()) {
    bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(String(title).trim())}</w:t></w:r></w:p>`);
  }
  if (updatedAt && String(updatedAt).trim()) {
    bodyParts.push(`<w:p><w:pPr><w:spacing w:after="160"/></w:pPr><w:r><w:rPr><w:color w:val="6B7280"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(`更新时间：${String(updatedAt).trim()}`)}</w:t></w:r></w:p>`);
  }

  const renderBlock = (block, extraPPr = '') => {
    if (!block) return;
    switch (block.type) {
      case 'heading': {
        const lvl = Math.max(1, Math.min(6, Number(block.level) || 1));
        const runsXml = (block.runs || []).map((r) => buildWordRunXml(r)).join('');
        bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="Heading${lvl}"/>${extraPPr}</w:pPr>${runsXml}</w:p>`);
        break;
      }
      case 'paragraph': {
        const alignVal = block.align === 'justify' ? 'both' : block.align;
        const jc = alignVal && alignVal !== 'left' ? `<w:jc w:val="${escapeXml(alignVal)}"/>` : '';
        const runsXml = (block.runs || []).map((r) => buildWordRunXml(r)).join('');
        bodyParts.push(`<w:p><w:pPr>${jc}${extraPPr}</w:pPr>${runsXml}</w:p>`);
        break;
      }
      case 'todo': {
        for (const it of block.items || []) {
          const check = it.done ? '☑ ' : '☐ ';
          const checkColor = it.done ? '1E8E3E' : '1A73E8';
          const checkXml = `<w:r><w:rPr><w:color w:val="${checkColor}"/><w:b/></w:rPr><w:t xml:space="preserve">${check}</w:t></w:r>`;
          const runsXml = (it.runs || []).map((r) => buildWordRunXml(r, it.done ? { strike: true, color: '6B7280' } : {})).join('');
          bodyParts.push(`<w:p><w:pPr><w:ind w:left="240"/><w:spacing w:after="60"/>${extraPPr}</w:pPr>${checkXml}${runsXml}</w:p>`);
        }
        break;
      }
      case 'list': {
        const renderList = (lst, depth) => {
          (lst.items || []).forEach((it, idx) => {
            const left = 360 + depth * 300;
            const marker = lst.ordered ? `${idx + 1}. ` : '• ';
            const mXml = `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeXml(marker)}</w:t></w:r>`;
            const runsXml = (it.runs || []).map((r) => buildWordRunXml(r)).join('');
            bodyParts.push(`<w:p><w:pPr><w:ind w:left="${left}" w:hanging="220"/><w:spacing w:after="60"/>${extraPPr}</w:pPr>${mXml}${runsXml}</w:p>`);
            for (const ch of it.children || []) renderList(ch, depth + 1);
          });
        };
        renderList(block, 0);
        break;
      }
      case 'blockquote': {
        for (const inner of block.blocks || []) {
          if (inner.type === 'paragraph' || inner.type === 'heading') {
            const runsXml = (inner.runs || []).map((r) => buildWordRunXml(r)).join('');
            bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr>${runsXml}</w:p>`);
          } else {
            renderBlock(inner, '<w:ind w:left="240"/>');
          }
        }
        break;
      }
      case 'code': {
        const lines = String(block.text || '').replace(/\n$/, '').split('\n');
        const runsXml = lines.map((line, idx) => {
          const br = idx > 0 ? '<w:br/>' : '';
          return `<w:r>${br}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r>`;
        }).join('');
        bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="CodeBlock"/></w:pPr>${runsXml}</w:p>`);
        break;
      }
      case 'divider': {
        if (block.label) {
          bodyParts.push(`<w:p><w:pPr><w:jc w:val="center"/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="CBD5E1"/></w:pBdr><w:spacing w:before="120" w:after="120"/></w:pPr><w:r><w:rPr><w:color w:val="6B7280"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(block.label)}</w:t></w:r></w:p>`);
        } else {
          bodyParts.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr><w:spacing w:before="120" w:after="120"/></w:pPr></w:p>');
        }
        break;
      }
      case 'table': {
        const rows = block.rows || [];
        if (!rows.length) break;
        const colCount = Math.max(...rows.map((r) => (r.cells || []).length), 1);
        const colWidth = Math.floor(9000 / colCount);
        const gridXml = Array(colCount).fill(`<w:gridCol w:w="${colWidth}"/>`).join('');
        const tblRowsXml = rows.map((r, rIdx) => {
          const isHeader = rIdx === 0 || (r.cells || []).some((c) => c.header);
          const cellsXml = [];
          for (let ci = 0; ci < colCount; ci += 1) {
            const cell = r.cells[ci];
            const shd = isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="EEF2F7"/>' : '';
            const runsXml = cell ? (cell.runs || []).map((run) => buildWordRunXml(run, isHeader ? { bold: true } : {})).join('') : '';
            cellsXml.push(
              `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/>${shd}` +
              `<w:tcMar><w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>` +
              `</w:tcPr><w:p><w:pPr><w:spacing w:after="0" w:line="260" w:lineRule="auto"/></w:pPr>${runsXml}</w:p></w:tc>`
            );
          }
          return `<w:tr>${cellsXml.join('')}</w:tr>`;
        }).join('');
        bodyParts.push(
          `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/>` +
          `<w:tblBorders>` +
          `<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>` +
          `</w:tblBorders></w:tblPr><w:tblGrid>${gridXml}</w:tblGrid>${tblRowsXml}</w:tbl>`
        );
        bodyParts.push('<w:p><w:pPr><w:spacing w:after="80"/></w:pPr></w:p>');
        break;
      }
      case 'image': {
        const matched = findMatchingImage(block, images, usedImageIndices);
        if (matched) {
          bodyParts.push(registerImage(matched, block.alt || block.filename || 'image'));
        } else {
          bodyParts.push(`<w:p><w:pPr><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:color w:val="6B7280"/><w:i/></w:rPr><w:t xml:space="preserve">${escapeXml(`[图片: ${block.alt || block.filename || '无法加载'}]`)}</w:t></w:r></w:p>`);
        }
        break;
      }
      case 'attachment': {
        const label = block.name || block.filename || block.kind || '附件';
        bodyParts.push(`<w:p><w:pPr><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:color w:val="1A73E8"/></w:rPr><w:t xml:space="preserve">${escapeXml(`[附件: ${label}]`)}</w:t></w:r></w:p>`);
        break;
      }
      default:
        break;
    }
  };

  for (const b of blocks) renderBlock(b);

  // Append any unmatched images (e.g. handwriting note pages)
  for (let i = 0; i < images.length; i += 1) {
    if (usedImageIndices.has(i)) continue;
    const img = images[i];
    if (img && Buffer.isBuffer(img.buffer) && img.buffer.length > 0) {
      bodyParts.push(registerImage(img, img.filename || img.alt || `page-${i + 1}`));
    }
  }

  if (!bodyParts.length) {
    bodyParts.push('<w:p/>');
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    ${bodyParts.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const defaultExtXml = Array.from(extTypes.entries())
    .map(([ext, mime]) => `<Default Extension="${escapeXml(ext)}" ContentType="${escapeXml(mime)}"/>`)
    .join('');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${defaultExtXml}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${rels.join('\n  ')}
</Relationships>`;

  return createZipBuffer([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'word/styles.xml', data: buildDocxStylesXml() },
    { name: 'word/_rels/document.xml.rels', data: docRelsXml },
    { name: 'word/document.xml', data: documentXml },
    ...mediaFiles,
  ]);
}

/* ======================== Markdown .zip Builder ======================== */

function buildNoteMarkdownZipBuffer({ title = 'note', markdown = '', attachments = [] } = {}) {
  const safeBase = sanitizeExportFileName(title, 'note');
  const entries = [
    { name: `${safeBase}.md`, data: Buffer.from(String(markdown || ''), 'utf8') },
  ];
  for (const att of attachments || []) {
    if (!att || !att.zipPath || !Buffer.isBuffer(att.buffer)) continue;
    entries.push({ name: att.zipPath, data: att.buffer, compress: false });
  }
  return createZipBuffer(entries);
}

module.exports = {
  sanitizeExportFileName,
  buildContentDisposition,
  crc32,
  createZipBuffer,
  guessImageExtFromMime,
  readImageDimensions,
  parseVnoteHtmlToBlocks,
  vnoteHtmlToMarkdown,
  markdownToVnoteHtml,
  vnoteHtmlToPlainText,
  buildNoteDocxBuffer,
  buildNoteMarkdownZipBuffer,
};
