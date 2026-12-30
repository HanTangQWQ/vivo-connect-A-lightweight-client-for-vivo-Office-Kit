'use strict';

const EventEmitter = require('events');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const BRAND_DISPLAY_NAMES = Object.freeze({
  vivo: 'vivo',
  iqoo: 'iQOO',
  xiaomi: '小米',
  redmi: 'Redmi',
  poco: 'POCO',
  oppo: 'OPPO',
  oneplus: '一加',
  realme: 'realme',
  huawei: '华为',
  honor: '荣耀',
  samsung: '三星',
  google: 'Google',
  meizu: '魅族',
  nubia: '努比亚',
  lenovo: '联想',
  motorola: '摩托罗拉',
  sony: 'Sony',
  asus: '华硕',
  nothing: 'Nothing',
  zte: '中兴',
  blackshark: '黑鲨',
  redmagic: '红魔',
});

function formatBrandLabel(brand = '', manufacturer = '') {
  const raw = String(brand || manufacturer || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (BRAND_DISPLAY_NAMES[lower]) return BRAND_DISPLAY_NAMES[lower];
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function isVivoFamilyBrand(brand = '') {
  const lower = String(brand || '').trim().toLowerCase();
  return lower === 'vivo' || lower === 'iqoo';
}

const PLACEHOLDER_PROP_VALUES = new Set(['null', 'unknown', 'undefined', 'android', 'generic', 'device', 'localhost']);

function _cleanPropValue(val, { allowGeneric = false } = {}) {
  const s = String(val || '').trim();
  if (!s) return '';
  const lower = s.toLowerCase();
  if (allowGeneric) {
    if (lower === 'null' || lower === 'unknown' || lower === 'undefined') return '';
    return s;
  }
  if (PLACEHOLDER_PROP_VALUES.has(lower)) return '';
  return s;
}

function resolveMarketName({
  vivoMarket = '',
  productMarket = '',
  odmMarket = '',
  vendorMarket = '',
  systemMarket = '',
  oplusMarket = '',
  oplusMarket2 = '',
  huaweiMarket = '',
  persistDeviceName = '',
  deviceName = '',
  bluetoothName = '',
  modelProp = '',
  metaModel = '',
  serial = '',
} = {}) {
  const candidates = [
    vivoMarket,
    productMarket,
    odmMarket,
    vendorMarket,
    systemMarket,
    oplusMarket,
    oplusMarket2,
    huaweiMarket,
    persistDeviceName,
    deviceName,
    bluetoothName,
    modelProp,
    metaModel,
  ];
  for (const c of candidates) {
    const clean = _cleanPropValue(c);
    if (clean) return clean;
  }
  return _cleanPropValue(serial, { allowGeneric: true });
}

function isPadModelHint(text = '') {
  const raw = String(text || '').trim();
  if (!raw) return false;
  if (/平板/.test(raw)) return true;
  if (/(?:^|[^a-z])(?:i?pad|matepad|mipad|redmipad|xiaoxin|tablet)(?:$|[^a-z])/i.test(raw)) {
    return true;
  }
  if (/(?:^|[^a-z])tab(?:\s*[a-z]?\d+|\b)/i.test(raw)) {
    return true;
  }
  if (/\b(?:DPD|IPA|OPD|PA2[2-9]\d{2})\w*/i.test(raw)) return true;
  if (/\bSM-[XTP]\d{3}\w*/i.test(raw)) return true;
  if (/\b(?:TB-?[A-Z]?\d{3}|YT-[A-Z]?\d{3})\w*/i.test(raw)) return true;
  if (/\b\d{5}RP[A-Z0-9]{2,4}\b/i.test(raw)) return true;
  if (/\b(?:pipa|liuqin|yudi|nabu|elish|enuma|dagu|yunluo|xun|sheng|ruan|dizi|uke|muyu)\b/i.test(raw)) return true;
  if (/\b(?:HEY|ELN|DBR|BKY|WGR|GOT|TGR|BAH\d|KOB\d|PCE|MRX|SCM|AGS\d)-W\d{2}\b/i.test(raw)) return true;
  return false;
}

function inferAdbDeviceType({
  vivoDeviceType = '',
  characteristics = '',
  marketName = '',
  model = '',
  product = '',
  device = '',
  miuiTablet = '',
  oplusTablet = '',
  widthPixels = 0,
  heightPixels = 0,
  density = 0,
} = {}) {
  const vt = String(vivoDeviceType || '').trim().toLowerCase();
  if (vt === 'tablet' || vt === 'pad') return 'pad';
  if (vt === 'phone' || vt === 'foldable') return 'phone';
  const miTab = String(miuiTablet || '').trim().toLowerCase();
  if (miTab === '1' || miTab === 'true') return 'pad';
  const opTab = String(oplusTablet || '').trim().toLowerCase();
  if (opTab === '1' || opTab === 'true') return 'pad';
  if (/\btablet\b/i.test(String(characteristics || ''))) return 'pad';

  const combined = [marketName, model, product, device].filter(Boolean).join(' ');
  if (isPadModelHint(combined)) return 'pad';
  if (/\b(?:fold|flip|mix\s*fold|mate\s*x|magic\s*v|find\s*n|x\s*fold|z\s*fold|z\s*flip|phone|handset)\b|折叠/i.test(combined)) {
    return 'phone';
  }

  const w = Number(widthPixels) || 0;
  const h = Number(heightPixels) || 0;
  const dpi = Number(density) || 0;
  if (w > 0 && h > 0) {
    const minSide = Math.min(w, h);
    const maxSide = Math.max(w, h);
    const aspect = maxSide / minSide;
    if (dpi > 0) {
      const swDp = (minSide * 160) / dpi;
      if (swDp >= 600 && aspect >= 1.22 && aspect <= 1.88) return 'pad';
    } else if (minSide >= 1400 && aspect >= 1.25 && aspect <= 1.75) {
      return 'pad';
    }
  }
  return 'phone';
}

function inferDeviceFormFactor({
  vivoDeviceType = '',
  characteristics = '',
  marketName = '',
  model = '',
  product = '',
  device = '',
  miuiTablet = '',
  oplusTablet = '',
  widthPixels = 0,
  heightPixels = 0,
  density = 0,
  foldState = '',
} = {}) {
  const vt = String(vivoDeviceType || '').trim().toLowerCase();
  const combined = [marketName, model, product, device].filter(Boolean).join(' ');
  const fsRaw = String(foldState || '').trim().toLowerCase();
  const explicitOpen = fsRaw === 'open' || fsRaw === 'opened' || fsRaw === 'on' || fsRaw === 'unfolded';
  const explicitClosed = fsRaw === 'closed' || fsRaw === 'close' || fsRaw === 'off' || fsRaw === 'folded';
  const w = Number(widthPixels) || 0;
  const h = Number(heightPixels) || 0;
  const ratio = w > 0 && h > 0 ? Math.max(w, h) / Math.min(w, h) : 0;

  if (/\b(?:x\s*flip|z\s*flip|mix\s*flip|find\s*n\d*\s*flip|pocket\s*[s2]?|razr|flip)\d*\b|小折叠/i.test(combined)) {
    return { formFactor: 'flip', foldState: explicitClosed ? 'closed' : 'open' };
  }
  if (
    vt === 'foldable' ||
    /\b(?:x\s*fold|mix\s*fold|mate\s*x[t\d]*|magic\s*v[s\d]*|find\s*n\d*|z\s*fold|pixel\s*fold|fold)\d*\b|折叠/i.test(combined)
  ) {
    let resolvedFold = 'open';
    if (explicitOpen) resolvedFold = 'open';
    else if (explicitClosed) resolvedFold = 'closed';
    else if (ratio > 0) resolvedFold = ratio <= 1.38 ? 'open' : 'closed';
    return { formFactor: 'fold', foldState: resolvedFold };
  }
  const base = inferAdbDeviceType({
    vivoDeviceType,
    characteristics,
    marketName,
    model,
    product,
    device,
    miuiTablet,
    oplusTablet,
    widthPixels,
    heightPixels,
    density,
  });
  return { formFactor: base === 'pad' ? 'pad' : 'phone', foldState: '' };
}

function parseWmDensityOutput(stdout = '') {
  const text = String(stdout || '');
  const overrideMatch = text.match(/Override density:\s*(\d+)/i);
  const physicalMatch = text.match(/Physical density:\s*(\d+)/i);
  const plainMatch = text.match(/^\s*(\d{2,4})\s*$/m);
  const m = overrideMatch || physicalMatch || plainMatch;
  const val = m ? Number(m[1]) || 0 : 0;
  return val >= 80 && val <= 1200 ? val : 0;
}

function parseWmSizeOutput(stdout = '') {
  const text = String(stdout || '');
  const overrideMatch = text.match(/Override size:\s*(\d+)x(\d+)/i);
  const physicalMatch = text.match(/Physical size:\s*(\d+)x(\d+)/i);
  const m = overrideMatch || physicalMatch;
  if (!m) return { widthPixels: 0, heightPixels: 0 };
  return {
    widthPixels: Number(m[1]) || 0,
    heightPixels: Number(m[2]) || 0,
  };
}

function parseDfStorageOutput(stdout = '') {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = lines[i].match(/\s+(\d+)\s+(\d+)\s+(\d+)\s+\d+%/);
    if (m) {
      const totalKb = Number(m[1]) || 0;
      const availKb = Number(m[3]) || 0;
      return {
        totalByte: totalKb * 1024,
        availableByte: availKb * 1024,
      };
    }
  }
  return { totalByte: 0, availableByte: 0 };
}

function parseWlanIpOutput(stdout = '') {
  const text = String(stdout || '');
  const srcMatch = text.match(/\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})\b/);
  if (srcMatch && !srcMatch[1].startsWith('127.')) return srcMatch[1];
  const inetMatch = text.match(/\binet\s+(\d{1,3}(?:\.\d{1,3}){3})\/\d+/);
  if (inetMatch && !inetMatch[1].startsWith('127.')) return inetMatch[1];
  return '';
}

function extractHardwareIdFromMdnsName(rawName = '') {
  const cleaned = String(rawName || '')
    .trim()
    .replace(/\.$/, '')
    .replace(/\._adb-tls-connect\._tcp(?:\.local)?$/i, '')
    .trim();
  const m = cleaned.match(/^adb-(.+)-([A-Za-z0-9]{4,12})$/i);
  if (!m) return '';
  const hw = String(m[1] || '').trim();
  if (hw.length < 4 || /\s/.test(hw)) return '';
  return hw;
}

function parseAdbMdnsServices(stdout = '') {
  const results = [];
  const seen = new Set();
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /list of discovered/i.test(line)) continue;
    if (!/_adb-tls-connect\._tcp/i.test(line)) continue;
    const m = line.match(/^(\S+)\s+(_adb-tls-connect\._tcp\.?)\s+(\d{1,3}(?:\.\d{1,3}){3}):(\d+)\b/i);
    if (!m) continue;
    const ip = m[3];
    const port = Number(m[4]) || 0;
    if (!ip || port <= 0 || port > 65535) continue;
    const serial = `${ip}:${port}`;
    if (seen.has(serial)) continue;
    seen.add(serial);
    results.push({
      name: m[1],
      serviceType: m[2].replace(/\.$/, ''),
      ip,
      port,
      serial,
      hardwareId: extractHardwareIdFromMdnsName(m[1]),
    });
  }
  return results;
}

function _encodeDnsName(name) {
  const parts = String(name || '').split('.').filter(Boolean);
  const bufs = [];
  for (const part of parts) {
    const b = Buffer.from(part, 'utf8');
    if (b.length === 0 || b.length > 63) continue;
    bufs.push(Buffer.from([b.length]), b);
  }
  bufs.push(Buffer.from([0]));
  return Buffer.concat(bufs);
}

function buildMdnsPtrQuery(service = '_adb-tls-connect._tcp.local', unicastResponse = true) {
  const hdr = Buffer.alloc(12);
  hdr.writeUInt16BE(1, 4); // QDCOUNT = 1
  const qname = _encodeDnsName(service);
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(12, 0); // QTYPE = PTR
  tail.writeUInt16BE(unicastResponse ? 0x8001 : 0x0001, 2); // QU or QM, IN
  return Buffer.concat([hdr, qname, tail]);
}

function _readDnsName(buf, startOffset) {
  const labels = [];
  let off = startOffset;
  let nextOff = startOffset;
  let jumped = false;
  let jumps = 0;
  while (off < buf.length && jumps < 32) {
    const len = buf[off];
    if (len === 0) {
      if (!jumped) nextOff = off + 1;
      return { name: labels.join('.'), nextOff };
    }
    if ((len & 0xc0) === 0xc0) {
      if (off + 1 >= buf.length) return { name: labels.join('.'), nextOff: buf.length };
      if (!jumped) nextOff = off + 2;
      const ptr = ((len & 0x3f) << 8) | buf[off + 1];
      off = ptr;
      jumped = true;
      jumps += 1;
      continue;
    }
    if (len > 63 || off + 1 + len > buf.length) {
      return { name: labels.join('.'), nextOff: buf.length };
    }
    labels.push(buf.slice(off + 1, off + 1 + len).toString('utf8'));
    off += 1 + len;
  }
  return { name: labels.join('.'), nextOff: jumped ? nextOff : off };
}

function parseMdnsResponsePacket(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return [];
  const qdCount = buf.readUInt16BE(4);
  const anCount = buf.readUInt16BE(6);
  const nsCount = buf.readUInt16BE(8);
  const arCount = buf.readUInt16BE(10);
  let off = 12;
  for (let i = 0; i < qdCount && off < buf.length; i += 1) {
    const q = _readDnsName(buf, off);
    off = q.nextOff + 4;
  }
  const totalRr = anCount + nsCount + arCount;
  const records = [];
  for (let i = 0; i < totalRr && off < buf.length; i += 1) {
    const nr = _readDnsName(buf, off);
    off = nr.nextOff;
    if (off + 10 > buf.length) break;
    const type = buf.readUInt16BE(off);
    const ttl = buf.readUInt32BE(off + 4);
    const rdlen = buf.readUInt16BE(off + 8);
    off += 10;
    if (off + rdlen > buf.length) break;
    if (type === 12) {
      records.push({ type: 'PTR', name: nr.name, ptr: _readDnsName(buf, off).name, ttl });
    } else if (type === 33 && rdlen > 6) {
      records.push({
        type: 'SRV',
        name: nr.name,
        port: buf.readUInt16BE(off + 4),
        target: _readDnsName(buf, off + 6).name,
        ttl,
      });
    } else if (type === 1 && rdlen === 4) {
      records.push({
        type: 'A',
        name: nr.name,
        ip: `${buf[off]}.${buf[off + 1]}.${buf[off + 2]}.${buf[off + 3]}`,
        ttl,
      });
    }
    off += rdlen;
  }
  return records;
}

function extractMdnsConnectServices(records, fallbackIp = '') {
  const norm = (s) => String(s || '').trim().replace(/\.$/, '').toLowerCase();
  const list = Array.isArray(records) ? records : [];
  const aByHost = new Map();
  const srvByInstance = new Map();
  const instances = [];

  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    // Treat strict TTL===0 as goodbye/expired; keep undefined or positive TTL as live
    if (r.ttl === 0) continue;
    if (r.type === 'A' && r.name && r.ip) {
      aByHost.set(norm(r.name), String(r.ip).trim());
    } else if (r.type === 'SRV' && r.name && r.port) {
      srvByInstance.set(norm(r.name), {
        rawName: String(r.name).trim().replace(/\.$/, ''),
        port: Number(r.port) || 0,
        target: norm(r.target),
      });
    } else if (r.type === 'PTR' && r.ptr) {
      const ptrName = String(r.ptr).trim().replace(/\.$/, '');
      if (/_adb-tls-connect\._tcp/i.test(r.name || '') || /_adb-tls-connect\._tcp/i.test(ptrName)) {
        instances.push(ptrName);
      }
    }
  }

  for (const [key, srv] of srvByInstance.entries()) {
    if (key.includes('_adb-tls-connect._tcp') && !instances.some((x) => norm(x) === key)) {
      instances.push(srv.rawName);
    }
  }

  const out = [];
  const seen = new Set();
  for (const inst of instances) {
    const srv = srvByInstance.get(norm(inst));
    if (!srv || srv.port <= 0 || srv.port > 65535) continue;
    const ip = aByHost.get(srv.target) || String(fallbackIp || '').trim();
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) || ip.startsWith('127.')) continue;
    const serial = `${ip}:${srv.port}`;
    if (seen.has(serial)) continue;
    seen.add(serial);
    const shortName = inst.replace(/\._adb-tls-connect\._tcp(?:\.local)?$/i, '') || inst;
    out.push({
      name: shortName,
      serviceType: '_adb-tls-connect._tcp',
      ip,
      port: srv.port,
      serial,
      hardwareId: extractHardwareIdFromMdnsName(shortName),
    });
  }
  return out;
}

function getMdnsIpv4Interfaces(interfacesMap = null) {
  const seen = new Set();
  const addrs = [];
  try {
    const map = interfacesMap && typeof interfacesMap === 'object' ? interfacesMap : os.networkInterfaces();
    for (const list of Object.values(map || {})) {
      for (const a of list || []) {
        if (!a || a.family !== 'IPv4' || a.internal || !a.address) continue;
        const addr = String(a.address).trim();
        if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(addr)) continue;
        // Skip APIPA (169.254.x.x) and RFC 2544 / proxy TUN virtual NICs (198.18.x.x - 198.19.x.x)
        if (addr.startsWith('169.254.') || addr.startsWith('198.18.') || addr.startsWith('198.19.')) continue;
        if (seen.has(addr)) continue;
        seen.add(addr);
        addrs.push(addr);
      }
    }
  } catch (_) {}
  return addrs;
}

function discoverMdnsConnectServicesUdp({
  timeoutMs = 1200,
  service = '_adb-tls-connect._tcp.local',
} = {}) {
  return new Promise((resolve) => {
    const found = new Map();
    const recordsBySender = new Map();
    const activeSockets = new Set();
    let settled = false;
    let timer = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      for (const sock of activeSockets) {
        try { sock.close(); } catch (_) {}
      }
      activeSockets.clear();
      resolve(Array.from(found.values()));
    };

    const qQu = buildMdnsPtrQuery(service, true);
    const qQm = buildMdnsPtrQuery(service, false);

    const openForInterface = (addr, usePort5353) => {
      if (settled) return;
      let sock;
      try {
        sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      } catch (_) {
        return;
      }
      activeSockets.add(sock);
      let bound = false;
      let fellBack = false;

      sock.on('error', () => {
        if (bound || settled) return;
        activeSockets.delete(sock);
        try { sock.close(); } catch (_) {}
        if (usePort5353 && !fellBack) {
          fellBack = true;
          openForInterface(addr, false);
        }
      });

      sock.on('message', (msg, rinfo) => {
        try {
          const sender = (rinfo && rinfo.address) || '';
          const recs = parseMdnsResponsePacket(msg);
          if (!recs.length) return;
          const prev = recordsBySender.get(sender) || [];
          const merged = prev.concat(recs);
          recordsBySender.set(sender, merged);
          for (const svc of extractMdnsConnectServices(merged, sender)) {
            found.set(svc.serial, svc);
          }
        } catch (_) {}
      });

      const bindOpts = addr
        ? { port: usePort5353 ? 5353 : 0, address: addr }
        : { port: usePort5353 ? 5353 : 0 };
      try {
        sock.bind(bindOpts, () => {
          if (settled) return;
          bound = true;
          if (usePort5353) {
            try {
              if (addr) sock.addMembership('224.0.0.251', addr);
              else sock.addMembership('224.0.0.251');
            } catch (_) {}
          }
          if (addr) {
            try { sock.setMulticastInterface(addr); } catch (_) {}
          }
          try { sock.send(qQu, 5353, '224.0.0.251'); } catch (_) {}
          if (usePort5353) {
            try { sock.send(qQm, 5353, '224.0.0.251'); } catch (_) {}
          }
        });
      } catch (_) {
        activeSockets.delete(sock);
        try { sock.close(); } catch (_) {}
        if (usePort5353 && !fellBack) {
          fellBack = true;
          openForInterface(addr, false);
        }
      }
    };

    const ifaces = getMdnsIpv4Interfaces();
    if (ifaces.length > 0) {
      for (const addr of ifaces) {
        openForInterface(addr, true);
      }
    } else {
      openForInterface('', true);
    }

    timer = setTimeout(finish, Math.max(200, Number(timeoutMs) || 1200));
    if (typeof timer.unref === 'function') timer.unref();
  });
}

class MdnsAdbWatcher extends EventEmitter {
  constructor({
    service = '_adb-tls-connect._tcp.local',
    emitCooldownMs = 10000,
    cacheTtlMs = 120000,
    onLog = () => {},
  } = {}) {
    super();
    this.service = service;
    this.emitCooldownMs = Math.max(0, Number(emitCooldownMs) || 0);
    this.cacheTtlMs = Math.max(1000, Number(cacheTtlMs) || 120000);
    this.onLog = typeof onLog === 'function' ? onLog : () => {};
    this._sockets = []; // [{ addr, sock, bound }]
    this._stopped = false;
    this._recordsBySender = new Map(); // senderIp -> { ts, records[] }
    this._known = new Map(); // serial -> { ...svc, lastSeenAt }
    this._lastEmitAt = new Map(); // serial -> { ts, hardwareId }
  }

  _getIpv4Ifaces() {
    return getMdnsIpv4Interfaces();
  }

  _pruneKnown(now = Date.now()) {
    for (const [k, v] of this._known.entries()) {
      if (!v || now - (Number(v.lastSeenAt) || 0) > this.cacheTtlMs) {
        this._known.delete(k);
        this._lastEmitAt.delete(k);
      }
    }
    for (const [k, em] of this._lastEmitAt.entries()) {
      if (!this._known.has(k) || !em || now - (Number(em.ts) || 0) > this.cacheTtlMs) {
        this._lastEmitAt.delete(k);
      }
    }
    while (this._known.size > 64) {
      const oldestKey = this._known.keys().next().value;
      if (oldestKey === undefined) break;
      this._known.delete(oldestKey);
    }
    for (const [sender, entry] of this._recordsBySender.entries()) {
      if (!entry || now - (Number(entry.ts) || 0) > 5000) {
        this._recordsBySender.delete(sender);
      }
    }
    while (this._recordsBySender.size > 64) {
      const oldestSender = this._recordsBySender.keys().next().value;
      if (oldestSender === undefined) break;
      this._recordsBySender.delete(oldestSender);
    }
  }

  _handleMessage(msg, rinfo = {}) {
    try {
      const now = Date.now();
      this._pruneKnown(now);
      const sender = String((rinfo && rinfo.address) || '').trim();
      const recs = parseMdnsResponsePacket(msg);
      if (!recs.length) return [];
      const norm = (s) => String(s || '').trim().replace(/\.$/, '').toLowerCase();
      const goodbyePtrNames = new Set();
      const goodbyeSrvNames = new Set();
      const goodbyeHosts = new Set();
      const liveRecs = [];
      for (const r of recs) {
        if (r && r.ttl === 0) {
          if (r.type === 'PTR' && r.ptr) goodbyePtrNames.add(norm(r.ptr));
          else if (r.type === 'SRV' && r.name) goodbyeSrvNames.add(norm(r.name));
          else if (r.type === 'A' && r.ip) goodbyeHosts.add(String(r.ip).trim());
        } else {
          liveRecs.push(r);
        }
      }
      if (goodbyePtrNames.size > 0 || goodbyeSrvNames.size > 0 || goodbyeHosts.size > 0) {
        for (const [serial, entry] of Array.from(this._known.entries())) {
          const shortNorm = norm(entry && entry.name);
          const fullNorm = shortNorm ? `${shortNorm}._adb-tls-connect._tcp.local` : '';
          const matchPtr = fullNorm && (goodbyePtrNames.has(fullNorm) || goodbyePtrNames.has(shortNorm));
          const matchSrv = fullNorm && (goodbyeSrvNames.has(fullNorm) || goodbyeSrvNames.has(shortNorm));
          const matchHost = entry && entry.ip && goodbyeHosts.has(String(entry.ip).trim());
          if (matchPtr || matchSrv || matchHost) {
            this._known.delete(serial);
            this._lastEmitAt.delete(serial);
            this.emit('service-lost', { serial, name: entry.name, ip: entry.ip, port: entry.port });
          }
        }
      }
      if (!liveRecs.length) return [];
      const prev = sender ? this._recordsBySender.get(sender) : null;
      const baseRecs = (prev && now - prev.ts <= 5000 ? prev.records : []).filter((r) => {
        if (!r) return false;
        if (r.type === 'PTR' && r.ptr && goodbyePtrNames.has(norm(r.ptr))) return false;
        if (r.type === 'SRV' && r.name && goodbyeSrvNames.has(norm(r.name))) return false;
        if (r.type === 'A' && r.ip && goodbyeHosts.has(String(r.ip).trim())) return false;
        return true;
      });
      const merged = baseRecs.concat(liveRecs).slice(-64);
      if (sender) {
        this._recordsBySender.set(sender, { ts: now, records: merged });
      }
      const services = extractMdnsConnectServices(merged, sender);
      const emitted = [];
      for (const svc of services) {
        const entry = {
          name: svc.name,
          serviceType: svc.serviceType,
          ip: svc.ip,
          port: svc.port,
          serial: svc.serial,
          hardwareId: svc.hardwareId || extractHardwareIdFromMdnsName(svc.name),
          lastSeenAt: now,
        };
        const prevKnown = this._known.get(entry.serial);
        if (prevKnown && prevKnown.hardwareId && !entry.hardwareId) {
          entry.hardwareId = prevKnown.hardwareId;
        }
        this._known.set(entry.serial, entry);

        const lastEm = this._lastEmitAt.get(entry.serial);
        const gainedHw = Boolean(entry.hardwareId && (!lastEm || !lastEm.hardwareId));
        const cooldownExpired = !lastEm || now - lastEm.ts >= this.emitCooldownMs;
        if (gainedHw || cooldownExpired) {
          this._lastEmitAt.set(entry.serial, { ts: now, hardwareId: entry.hardwareId });
          const payload = {
            name: entry.name,
            serviceType: entry.serviceType,
            ip: entry.ip,
            port: entry.port,
            serial: entry.serial,
            hardwareId: entry.hardwareId,
          };
          emitted.push(payload);
          this.emit('service', payload);
        }
      }
      return emitted;
    } catch (_) {
      return [];
    }
  }

  start() {
    if (this._sockets.length > 0) return true;
    this._stopped = false;
    const ifaces = this._getIpv4Ifaces();
    const targets = ifaces.length > 0 ? ifaces : [''];
    let startedAny = false;

    const openOnIface = (addr, usePort5353) => {
      if (this._stopped) return false;
      let sock = null;
      try {
        sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      } catch (err) {
        this.onLog('warn', `mDNS 被动监听创建失败 (${addr || '0.0.0.0'}): ${err.message}`);
        return false;
      }
      const entry = { addr, sock, bound: false };
      this._sockets.push(entry);

      sock.on('error', (err) => {
        const code = err && err.code;
        if (!entry.bound && usePort5353 && (code === 'EADDRINUSE' || code === 'EACCES')) {
          this._sockets = this._sockets.filter((item) => item !== entry);
          try { sock.close(); } catch (_) {}
          openOnIface(addr, false);
          return;
        }
        this.onLog('warn', `mDNS 被动监听异常 (${addr || '0.0.0.0'}): ${err.message}`);
        if (!entry.bound) {
          this._sockets = this._sockets.filter((item) => item !== entry);
          try { sock.close(); } catch (_) {}
        }
      });
      sock.on('message', (msg, rinfo) => this._handleMessage(msg, rinfo));

      try {
        const isWin = process.platform === 'win32';
        const bindOpts = isWin && addr
          ? { port: usePort5353 ? 5353 : 0, address: addr }
          : { port: usePort5353 ? 5353 : 0 };
        sock.bind(bindOpts, () => {
          if (this._stopped || entry.sock !== sock) return;
          entry.bound = true;
          if (usePort5353) {
            try {
              if (addr) sock.addMembership('224.0.0.251', addr);
              else sock.addMembership('224.0.0.251');
            } catch (_) {}
          }
          if (addr) {
            try { sock.setMulticastInterface(addr); } catch (_) {}
          }
          try { sock.unref(); } catch (_) {}
          this._sendQueryOnEntry(entry);
        });
        try { sock.unref(); } catch (_) {}
        return true;
      } catch (err) {
        this._sockets = this._sockets.filter((item) => item !== entry);
        try { sock.close(); } catch (_) {}
        if (usePort5353) {
          return openOnIface(addr, false);
        }
        this.onLog('warn', `mDNS 被动监听绑定失败 (${addr || '0.0.0.0'}): ${err.message}`);
        return false;
      }
    };

    for (const addr of targets) {
      if (openOnIface(addr, true)) startedAny = true;
    }
    return startedAny && this._sockets.length > 0;
  }

  _sendQueryOnEntry(entry) {
    if (!entry || !entry.sock || !entry.bound) return false;
    try {
      const qQu = buildMdnsPtrQuery(this.service, true);
      const qQm = buildMdnsPtrQuery(this.service, false);
      entry.sock.send(qQu, 5353, '224.0.0.251');
      entry.sock.send(qQm, 5353, '224.0.0.251');
      return true;
    } catch (_) {
      return false;
    }
  }

  sendQuery() {
    let sent = false;
    for (const entry of this._sockets) {
      if (this._sendQueryOnEntry(entry)) sent = true;
    }
    return sent;
  }

  getKnownServices(maxAgeMs = this.cacheTtlMs) {
    const now = Date.now();
    const limit = Math.max(0, Number(maxAgeMs) || 0);
    const out = [];
    for (const entry of this._known.values()) {
      if (!entry) continue;
      if (limit > 0 && now - (Number(entry.lastSeenAt) || 0) > limit) continue;
      out.push({
        name: entry.name,
        serviceType: entry.serviceType,
        ip: entry.ip,
        port: entry.port,
        serial: entry.serial,
        hardwareId: entry.hardwareId || '',
      });
    }
    return out;
  }

  stop() {
    this._stopped = true;
    const list = this._sockets;
    this._sockets = [];
    for (const entry of list) {
      entry.bound = false;
      if (entry.sock) {
        try { entry.sock.close(); } catch (_) {}
      }
    }
    this._recordsBySender.clear();
    this._known.clear();
    this._lastEmitAt.clear();
  }
}

function parseBatteryOutput(stdout = '') {
  const text = String(stdout || '');
  const lvlMatch = text.match(/\blevel:\s*(\d+)/i);
  const scaleMatch = text.match(/\bscale:\s*(\d+)/i);
  const acMatch = text.match(/\bAC powered:\s*(true|false)/i);
  const usbMatch = text.match(/\bUSB powered:\s*(true|false)/i);
  const wlMatch = text.match(/\bWireless powered:\s*(true|false)/i);
  const statusMatch = text.match(/\bstatus:\s*(\d+)/i);
  let batteryLevel = null;
  if (lvlMatch) {
    const lvl = Number(lvlMatch[1]);
    const scale = scaleMatch ? Math.max(1, Number(scaleMatch[1])) : 100;
    batteryLevel = Math.max(0, Math.min(100, Math.round((lvl / scale) * 100)));
  }
  const batteryCharging =
    (acMatch && acMatch[1] === 'true') ||
    (usbMatch && usbMatch[1] === 'true') ||
    (wlMatch && wlMatch[1] === 'true') ||
    (statusMatch && Number(statusMatch[1]) === 2) ||
    false;
  return { batteryLevel, batteryCharging };
}

function _cleanSettingValue(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s === 'null' || s === 'undefined') return '';
  return s;
}

function _parsePercentInt(raw) {
  const s = _cleanSettingValue(raw);
  if (!/^-?\d+$/.test(s)) return null;
  const n = parseInt(s, 10);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return n;
}

function parseStylusOutput(stdout = '') {
  const map = {};
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const idx = rawLine.indexOf('=');
    if (idx <= 0) continue;
    const key = rawLine.slice(0, idx).trim();
    const val = rawLine.slice(idx + 1);
    map[key] = _cleanSettingValue(val);
  }
  const name = map.name || '';
  const address = map.addr || '';
  const stateRaw = map.state || '';
  const connectState = /^-?\d+$/.test(stateRaw) ? parseInt(stateRaw, 10) : null;
  const connected = connectState !== null && (connectState & 1) !== 0;
  const active = connectState !== null && (connectState & 2) !== 0;
  const attached = connectState !== null && (connectState & 4) !== 0;
  const hasConnected = map.has === '1' || connected;
  const typeId = map.typeId || '';
  const firmwareVersion = map.fw || '';
  const batteryLevel = _parsePercentInt(map.bat);
  const dailyMinBattery = _parsePercentInt(map.minBat);
  const batInfo = map.batInfo || '';
  const txEnabled = map.txEn === '1';
  const charging = txEnabled || /charging/i.test(batInfo);

  if (!(name || connected || attached || (hasConnected && (address || firmwareVersion || typeId)))) {
    return null;
  }

  return {
    name: name || 'vivo 手写笔',
    address,
    connected,
    active,
    attached,
    charging,
    connectState,
    batteryLevel,
    dailyMinBattery,
    firmwareVersion,
    typeId,
    hasConnected,
    txEnabled,
    batInfo,
    updatedAt: Date.now(),
  };
}

function _assertSafeStoragePath(physicalPath) {
  const p = String(physicalPath || '').trim();
  if (!p || !p.startsWith('/') || /[\0\r\n]/.test(p)) {
    throw new Error(`非法设备路径: ${physicalPath}`);
  }
  const norm = path.posix.normalize(p).replace(/\/+$/, '') || '/';
  const allowed =
    norm === '/storage/emulated/0' ||
    norm.startsWith('/storage/emulated/0/') ||
    norm.startsWith('/storage/') ||
    norm === '/sdcard' ||
    norm.startsWith('/sdcard/') ||
    norm.startsWith('/mnt/sdcard/');
  if (!allowed || norm === '/storage' || norm === '/storage/emulated' || norm === '/storage/self') {
    throw new Error(`出于安全保护，仅允许操作用户存储目录: ${norm}`);
  }
  return norm;
}

/**
 * Parse `adb shell content query --uri ... --projection k1:k2:...` output.
 * Preserves commas, `=`, and multiline continuations inside field values by using ordered projection keys.
 * @param {string} stdout
 * @param {Array<string>} keys
 * @returns {Array<Record<string, string|null>>}
 */
function parseContentQueryOutput(stdout, keys) {
  const keyList = Array.isArray(keys) ? keys.filter(Boolean) : [];
  const raw = String(stdout || '');
  if (!raw.trim() || /^No result found\.?$/im.test(raw.trim())) return [];

  const rowBlocks = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^Row:\s+\d+\s+(.*)$/);
    if (m) {
      rowBlocks.push(m[1]);
    } else if (rowBlocks.length > 0 && line.trim() !== '') {
      rowBlocks[rowBlocks.length - 1] += `\n${line}`;
    } else if (rowBlocks.length > 0 && line === '') {
      rowBlocks[rowBlocks.length - 1] += '\n';
    }
  }

  const rows = [];
  for (const block of rowBlocks) {
    const obj = {};
    if (!keyList.length) {
      for (const pair of block.split(/,\s*/)) {
        const eq = pair.indexOf('=');
        if (eq > 0) {
          const k = pair.slice(0, eq).trim();
          const v = pair.slice(eq + 1);
          obj[k] = v === 'NULL' ? null : v;
        }
      }
      rows.push(obj);
      continue;
    }

    const positions = [];
    let searchFrom = 0;
    for (let i = 0; i < keyList.length; i += 1) {
      const k = keyList[i];
      const needle = i === 0 ? `${k}=` : `, ${k}=`;
      const idx = block.indexOf(needle, searchFrom);
      if (idx === -1) {
        positions.push(null);
      } else {
        const valStart = idx + needle.length;
        positions.push({ key: k, keyStart: idx, valStart });
        searchFrom = valStart;
      }
    }

    for (let i = 0; i < keyList.length; i += 1) {
      const cur = positions[i];
      if (!cur) {
        obj[keyList[i]] = null;
        continue;
      }
      let valEnd = block.length;
      for (let j = i + 1; j < keyList.length; j += 1) {
        if (positions[j]) {
          valEnd = positions[j].keyStart;
          break;
        }
      }
      const val = block.slice(cur.valStart, valEnd);
      obj[cur.key] = val === 'NULL' ? null : val;
    }
    rows.push(obj);
  }
  return rows;
}

/**
 * Manages USB Android device discovery, port forwarding, and AdbPortalService startup via bundled adb.exe.
 */
class AdbManager extends EventEmitter {
  constructor(adbPath) {
    super();
    this.adbPath = adbPath || AdbManager.resolveAdbPath();
    // serial -> hardware identity (ro.serialno), used to correlate USB and wireless transports
    this._identityCache = new Map();
    // serial -> enriched device metadata, preserved across quick listDevices() polls
    this._deviceMetaCache = new Map();
    // serials currently being disconnected after going offline over wireless ADB
    this._cleaningOffline = new Set();
  }

  /**
   * Classify an ADB serial as a wired (USB) or wireless (tcp/ip) transport.
   * @param {string} serial
   * @returns {'usb'|'wireless'}
   */
  static classifyTransport(serial) {
    return /:\d+$|\._adb-tls-connect\._tcp\.?$/i.test(String(serial || '').trim()) ? 'wireless' : 'usb';
  }

  /**
   * Cached hardware identity for an ADB serial (empty when unknown).
   * @param {string} serial
   * @returns {string}
   */
  getIdentity(serial) {
    return this._identityCache.get(String(serial || '')) || '';
  }

  /**
   * Query and cache the hardware identity (`ro.serialno`) of one ADB serial.
   * @param {string} serial
   * @returns {Promise<string>}
   */
  async resolveIdentity(serial) {
    const key = String(serial || '').trim();
    if (!key) return '';
    if (this._identityCache.has(key)) return this._identityCache.get(key);
    let value = (await this._safeShell(key, ['getprop', 'ro.serialno'])).trim();
    if (!value) value = (await this._safeShell(key, ['getprop', 'ro.boot.serialno'])).trim();
    if (value) this._identityCache.set(key, value);
    return value;
  }

  /**
   * Locate bundled adb.exe in pcsuite/adb_41 or pcsuite/adb, with env/PATH fallback.
   * @returns {string}
   */
  static resolveAdbPath() {
    if (process.env.VIVO_ADB_PATH && fs.existsSync(process.env.VIVO_ADB_PATH)) {
      return process.env.VIVO_ADB_PATH;
    }
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'adb', 'adb.exe') : '',
      path.resolve(__dirname, '..', 'vendor', 'adb', 'adb.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'adb_41', 'adb.exe'),
      path.resolve(__dirname, '..', '..', 'pcsuite', 'adb', 'adb.exe'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return 'adb';
  }

  /**
   * Execute adb.exe with argument array (no shell interpolation).
   * @param {string[]} args
   * @param {number} [timeoutMs]
   * @returns {Promise<{stdout: string, stderr: string}>}
   */
  runAdb(args, timeoutMs = 10000, maxBuffer = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      execFile(
        this.adbPath,
        args,
        { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer },
        (err, stdout, stderr) => {
          if (err) {
            err.stdout = stdout || '';
            err.stderr = stderr || '';
            reject(err);
            return;
          }
          resolve({ stdout: stdout || '', stderr: stderr || '' });
        }
      );
    });
  }

  /**
   * Safely query a single adb shell output string; returns empty string on error.
   * @param {string} serial
   * @param {string[]} shellArgs
   * @returns {Promise<string>}
   */
  async _safeShell(serial, shellArgs) {
    try {
      const { stdout } = await this.runAdb(['-s', serial, 'shell', ...shellArgs], 5000);
      return stdout.trim();
    } catch (_) {
      return '';
    }
  }

  async _queryBatchedDeviceProps(serial, { includeRuntime = false } = {}) {
    const scriptLines = [
      'echo __VC_BATCH_OK__',
      'echo vivoMarket=$(getprop ro.vivo.market.name 2>/dev/null)',
      'echo productMarket=$(getprop ro.product.marketname 2>/dev/null)',
      'echo odmMarket=$(getprop ro.product.odm.marketname 2>/dev/null)',
      'echo vendorMarket=$(getprop ro.product.vendor.marketname 2>/dev/null)',
      'echo systemMarket=$(getprop ro.product.system.marketname 2>/dev/null)',
      'echo oplusMarket=$(getprop ro.vendor.oplus.market.name 2>/dev/null)',
      'echo oplusMarket2=$(getprop ro.oplus.market.name 2>/dev/null)',
      'echo huaweiMarket=$(getprop ro.config.marketing_name 2>/dev/null)',
      'echo persistDeviceName=$(getprop persist.sys.device_name 2>/dev/null)',
      'echo deviceName=$(settings get global device_name 2>/dev/null)',
      'echo bluetoothName=$(settings get secure bluetooth_name 2>/dev/null)',
      'echo modelProp=$(getprop ro.product.model 2>/dev/null)',
      'echo brandProp=$(getprop ro.product.brand 2>/dev/null)',
      'echo manufacturerProp=$(getprop ro.product.manufacturer 2>/dev/null)',
      'echo deviceProp=$(getprop ro.product.device 2>/dev/null)',
      'echo devTypeProp=$(getprop ro.vivo.device.type 2>/dev/null)',
      'echo characteristicsProp=$(getprop ro.build.characteristics 2>/dev/null)',
      'echo miuiTablet=$(getprop persist.sys.miui_tablet 2>/dev/null)',
      'echo oplusTablet=$(getprop ro.oplus.tablet 2>/dev/null)',
      'echo sdkProp=$(getprop ro.build.version.sdk 2>/dev/null)',
      'echo releaseProp=$(getprop ro.build.version.release 2>/dev/null)',
      'echo suiteProp=$(getprop sys.usb.office.suite 2>/dev/null)',
      'echo connbaseRaw=$(settings get secure connbase_id 2>/dev/null)',
      'echo pmPath=$(pm path com.vivo.pcsuite 2>/dev/null)',
      'echo serialno=$(getprop ro.serialno 2>/dev/null)',
      'echo bootSerialno=$(getprop ro.boot.serialno 2>/dev/null)',
      'echo sfDensity=$(getprop ro.sf.lcd_density 2>/dev/null)',
      'echo wmSize=$(wm size 2>/dev/null | tr "\\n" "|")',
      'echo wmDensity=$(wm density 2>/dev/null | tr "\\n" "|")',
      'echo keyguardLine=$(dumpsys window policy 2>/dev/null | grep -m 1 "mIsShowing=" || true)',
    ];
    if (includeRuntime) {
      scriptLines.push(
        'echo dfStorage=$(df -k /storage/emulated/0 2>/dev/null | tail -n 1)',
        'echo dfData=$(df -k /data 2>/dev/null | tail -n 1)',
        'echo ipRoute=$(ip route 2>/dev/null | grep -m 1 "src " || true)',
        'echo batteryBlock=$(dumpsys battery 2>/dev/null | tr "\\n" "|")'
      );
    }
    const out = await this._safeShell(serial, [scriptLines.join('; ')]);
    if (!out || !out.includes('__VC_BATCH_OK__')) {
      return null;
    }
    const map = {};
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line === '__VC_BATCH_OK__') continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const k = line.slice(0, eqIdx).trim();
      const v = line.slice(eqIdx + 1).trim();
      map[k] = v;
    }
    return map;
  }

  /**
   * List connected ADB devices with transport (`usb` / `wireless`), model, type, connbase_id,
   * lock state and pcsuite package check. `quick` skips the shell enrichment and only uses
   * cached enriched metadata / hardware identity, which keeps polling cheap.
   * @param {{ quick?: boolean }} [opts]
   * @returns {Promise<Array<object>>}
   */
  async listDevices({ quick = false } = {}) {
    const { stdout } = await this.runAdb(['devices', '-l'], 8000);
    const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const rawDevices = [];

    for (const line of lines) {
      if (line.startsWith('List of devices') || line.startsWith('*')) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 2) continue;
      const serial = parts[0];
      const state = parts[1];
      const meta = {};
      for (const token of parts.slice(2)) {
        const idx = token.indexOf(':');
        if (idx > 0) meta[token.slice(0, idx)] = token.slice(idx + 1);
      }
      rawDevices.push({ serial, state, meta });
    }

    const offlineWireless = [];
    const activeRaw = [];
    for (const d of rawDevices) {
      if (AdbManager.classifyTransport(d.serial) === 'wireless' && d.state === 'offline') {
        offlineWireless.push(d);
      } else {
        activeRaw.push(d);
      }
    }

    if (offlineWireless.length > 0) {
      const cleanTasks = [];
      for (const d of offlineWireless) {
        this._deviceMetaCache.delete(d.serial);
        if (this._cleaningOffline.has(d.serial)) continue;
        this._cleaningOffline.add(d.serial);
        const task = Promise.resolve()
          .then(() => this.runAdb(['disconnect', d.serial], 3000))
          .catch(() => {})
          .finally(() => {
            this._cleaningOffline.delete(d.serial);
            this.emit('offline-wireless-cleaned', d.serial);
          });
        cleanTasks.push(task);
      }
      if (cleanTasks.length > 0) {
        await Promise.race([
          Promise.allSettled(cleanTasks),
          new Promise((resolve) => {
            const t = setTimeout(resolve, 3000);
            if (typeof t.unref === 'function') t.unref();
          }),
        ]);
      }
    }

    const baseDevice = ({ serial, state, meta }) => {
      const modelName = meta.model || serial;
      const cached = state === 'device' ? this._deviceMetaCache.get(serial) : null;
      const base = {
        serial,
        state,
        transport: AdbManager.classifyTransport(serial),
        hardwareId: this.getIdentity(serial),
        model: modelName,
        rawModel: modelName,
        brand: '',
        manufacturer: '',
        brandLabel: '',
        isVivoBrand: null,
        deviceType: inferAdbDeviceType({ model: modelName, product: meta.product || '', device: meta.device || '' }),
        sdkVer: null,
        androidVersion: '',
        connbaseId: '',
        pcsuiteInstalled: null,
        screenLocked: null,
        usbOfficeSuite: '',
        widthPixels: 0,
        heightPixels: 0,
        density: 0,
        _enriched: false,
      };
      if (cached) {
        return {
          ...base,
          ...cached,
          serial,
          state,
          transport: base.transport,
          hardwareId: cached.hardwareId || base.hardwareId,
          _enriched: true,
        };
      }
      return base;
    };

    if (quick) {
      return activeRaw.map(baseDevice);
    }

    const onlineSerials = new Set(activeRaw.filter((d) => d.state === 'device').map((d) => d.serial));
    for (const key of Array.from(this._deviceMetaCache.keys())) {
      if (!onlineSerials.has(key)) this._deviceMetaCache.delete(key);
    }

    const enriched = await Promise.all(
      activeRaw.map(async ({ serial, state, meta }) => {
        const base = baseDevice({ serial, state, meta });
        if (state !== 'device') return base;

        const batched = await this._queryBatchedDeviceProps(serial, { includeRuntime: false });
        let vivoMarket, productMarket, odmMarket, vendorMarket, systemMarket;
        let oplusMarket, oplusMarket2, huaweiMarket, persistDeviceName, deviceNameProp, bluetoothName;
        let modelProp, brandProp, manufacturerProp, deviceProp;
        let devTypeProp, characteristicsProp, miuiTablet, oplusTablet;
        let sdkProp, releaseProp, suiteProp, connbaseRaw, pmPath, policyOut, hardwareId;
        let wmOut = '', wmDensityOut = '', sfDensity = '';

        if (batched) {
          ({
            vivoMarket = '',
            productMarket = '',
            odmMarket = '',
            vendorMarket = '',
            systemMarket = '',
            oplusMarket = '',
            oplusMarket2 = '',
            huaweiMarket = '',
            persistDeviceName = '',
            deviceName: deviceNameProp = '',
            bluetoothName = '',
            modelProp = '',
            brandProp = '',
            manufacturerProp = '',
            deviceProp = '',
            devTypeProp = '',
            characteristicsProp = '',
            miuiTablet = '',
            oplusTablet = '',
            sdkProp = '',
            releaseProp = '',
            suiteProp = '',
            connbaseRaw = '',
            pmPath = '',
            keyguardLine: policyOut = '',
            wmSize: wmOut = '',
            wmDensity: wmDensityOut = '',
            sfDensity = '',
          } = batched);
          wmOut = wmOut.replace(/\|/g, '\n');
          wmDensityOut = wmDensityOut.replace(/\|/g, '\n');
          hardwareId = _cleanPropValue(batched.serialno, { allowGeneric: true }) || _cleanPropValue(batched.bootSerialno, { allowGeneric: true });
          if (hardwareId) this._identityCache.set(serial, hardwareId);
        } else {
          [
            vivoMarket,
            productMarket,
            oplusMarket,
            huaweiMarket,
            deviceNameProp,
            modelProp,
            brandProp,
            manufacturerProp,
            devTypeProp,
            characteristicsProp,
            sdkProp,
            releaseProp,
            suiteProp,
            connbaseRaw,
            pmPath,
            policyOut,
            hardwareId,
            wmOut,
            wmDensityOut,
          ] = await Promise.all([
            this._safeShell(serial, ['getprop', 'ro.vivo.market.name']),
            this._safeShell(serial, ['getprop', 'ro.product.marketname']),
            this._safeShell(serial, ['getprop', 'ro.vendor.oplus.market.name']),
            this._safeShell(serial, ['getprop', 'ro.config.marketing_name']),
            this._safeShell(serial, ['settings', 'get', 'global', 'device_name']),
            this._safeShell(serial, ['getprop', 'ro.product.model']),
            this._safeShell(serial, ['getprop', 'ro.product.brand']),
            this._safeShell(serial, ['getprop', 'ro.product.manufacturer']),
            this._safeShell(serial, ['getprop', 'ro.vivo.device.type']),
            this._safeShell(serial, ['getprop', 'ro.build.characteristics']),
            this._safeShell(serial, ['getprop', 'ro.build.version.sdk']),
            this._safeShell(serial, ['getprop', 'ro.build.version.release']),
            this._safeShell(serial, ['getprop', 'sys.usb.office.suite']),
            this._safeShell(serial, ['settings', 'get', 'secure', 'connbase_id']),
            this._safeShell(serial, ['pm', 'path', 'com.vivo.pcsuite']),
            this._safeShell(serial, ['dumpsys', 'window', 'policy']),
            this.resolveIdentity(serial),
            this._safeShell(serial, ['wm', 'size']),
            this._safeShell(serial, ['wm', 'density']),
          ]);
        }

        const connbaseVal = connbaseRaw && connbaseRaw !== 'null' ? connbaseRaw : '';
        const brand = _cleanPropValue(brandProp, { allowGeneric: true }).toLowerCase();
        const manufacturer = _cleanPropValue(manufacturerProp, { allowGeneric: true }).toLowerCase();
        const brandLabel = formatBrandLabel(brand, manufacturer);
        const resolvedModel = resolveMarketName({
          vivoMarket,
          productMarket,
          odmMarket,
          vendorMarket,
          systemMarket,
          oplusMarket,
          oplusMarket2,
          huaweiMarket,
          persistDeviceName,
          deviceName: deviceNameProp,
          bluetoothName,
          modelProp,
          metaModel: meta.model,
          serial,
        });
        const pcsuiteInstalled = String(pmPath || '').includes('package:');
        const { widthPixels, heightPixels } = parseWmSizeOutput(wmOut);
        const density = parseWmDensityOutput(wmDensityOut) || parseWmDensityOutput(sfDensity);
        const item = {
          ...base,
          model: resolvedModel || serial,
          rawModel: _cleanPropValue(modelProp, { allowGeneric: true }) || meta.model || serial,
          brand,
          manufacturer,
          brandLabel,
          isVivoBrand: isVivoFamilyBrand(brand) || pcsuiteInstalled,
          deviceType: inferAdbDeviceType({
            vivoDeviceType: devTypeProp,
            characteristics: characteristicsProp,
            marketName: resolvedModel,
            model: modelProp || meta.model,
            product: meta.product || '',
            device: deviceProp || meta.device || '',
            miuiTablet,
            oplusTablet,
            widthPixels,
            heightPixels,
            density,
          }),
          sdkVer: sdkProp ? parseInt(sdkProp, 10) : null,
          androidVersion: _cleanPropValue(releaseProp, { allowGeneric: true }),
          connbaseId: connbaseVal,
          pcsuiteInstalled,
          screenLocked: policyOut ? policyOut.includes('mIsShowing=true') : null,
          usbOfficeSuite: _cleanPropValue(suiteProp, { allowGeneric: true }),
          widthPixels,
          heightPixels,
          density,
          // hardware identity shared by USB and wireless transports of the same device
          hardwareId: hardwareId || base.hardwareId || connbaseVal,
          _enriched: true,
        };
        this._deviceMetaCache.set(serial, {
          model: item.model,
          rawModel: item.rawModel,
          brand: item.brand,
          manufacturer: item.manufacturer,
          brandLabel: item.brandLabel,
          isVivoBrand: item.isVivoBrand,
          deviceType: item.deviceType,
          sdkVer: item.sdkVer,
          androidVersion: item.androidVersion,
          connbaseId: item.connbaseId,
          pcsuiteInstalled: item.pcsuiteInstalled,
          screenLocked: item.screenLocked,
          usbOfficeSuite: item.usbOfficeSuite,
          widthPixels: item.widthPixels,
          heightPixels: item.heightPixels,
          density: item.density,
          hardwareId: item.hardwareId,
        });
        return item;
      })
    );

    return enriched;
  }

  /**
   * Query rich device metadata via ADB for generic (multi-brand) ADB-only interconnection.
   * @param {string} serial
   * @param {object|null} [deviceHint]
   * @returns {Promise<object>}
   */
  async queryDeviceInfo(serial, deviceHint = null) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');

    let stateOut = '';
    try {
      const stateRes = await this.runAdb(['-s', targetSerial, 'get-state'], 4000);
      stateOut = String((stateRes && stateRes.stdout) || '').trim();
    } catch (err) {
      const raw = `${(err && err.stderr) || ''} ${(err && err.message) || ''}`;
      if (/unauthorized/i.test(raw)) {
        throw new Error('设备未授权 USB 调试，请在手机上点击「允许 USB 调试」后重试');
      }
      throw new Error(`ADB 设备不在线 (${targetSerial}): ${(err && err.message) || 'offline'}`);
    }
    if (stateOut !== 'device') {
      if (stateOut === 'unauthorized') {
        throw new Error('设备未授权 USB 调试，请在手机上点击「允许 USB 调试」后重试');
      }
      throw new Error(`ADB 设备状态异常 (${stateOut || 'unknown'})`);
    }

    const batched = await this._queryBatchedDeviceProps(targetSerial, { includeRuntime: true });
    let vivoMarket, productMarket, odmMarket, vendorMarket, systemMarket;
    let oplusMarket, oplusMarket2, huaweiMarket, persistDeviceName, deviceNameProp, bluetoothName;
    let modelProp, brandProp, manufacturerProp, deviceProp;
    let devTypeProp, characteristicsProp, miuiTablet, oplusTablet;
    let sdkProp, releaseProp, hardwareIdRaw, wmOut, wmDensityOut = '', sfDensity = '', dfOut, dfDataOut = '', ipRouteOut, batteryOut;

    if (batched) {
      ({
        vivoMarket = '',
        productMarket = '',
        odmMarket = '',
        vendorMarket = '',
        systemMarket = '',
        oplusMarket = '',
        oplusMarket2 = '',
        huaweiMarket = '',
        persistDeviceName = '',
        deviceName: deviceNameProp = '',
        bluetoothName = '',
        modelProp = '',
        brandProp = '',
        manufacturerProp = '',
        deviceProp = '',
        devTypeProp = '',
        characteristicsProp = '',
        miuiTablet = '',
        oplusTablet = '',
        sdkProp = '',
        releaseProp = '',
        wmSize: wmOut = '',
        wmDensity: wmDensityOut = '',
        sfDensity = '',
        dfStorage: dfOut = '',
        dfData: dfDataOut = '',
        ipRoute: ipRouteOut = '',
        batteryBlock: batteryOut = '',
      } = batched);
      wmOut = wmOut.replace(/\|/g, '\n');
      wmDensityOut = wmDensityOut.replace(/\|/g, '\n');
      batteryOut = batteryOut.replace(/\|/g, '\n');
      hardwareIdRaw = _cleanPropValue(batched.serialno, { allowGeneric: true }) || _cleanPropValue(batched.bootSerialno, { allowGeneric: true });
      if (hardwareIdRaw) this._identityCache.set(targetSerial, hardwareIdRaw);
    } else {
      [
        vivoMarket,
        productMarket,
        oplusMarket,
        huaweiMarket,
        deviceNameProp,
        modelProp,
        brandProp,
        manufacturerProp,
        devTypeProp,
        characteristicsProp,
        sdkProp,
        releaseProp,
        hardwareIdRaw,
        wmOut,
        dfOut,
        ipRouteOut,
        batteryOut,
      ] = await Promise.all([
        this._safeShell(targetSerial, ['getprop', 'ro.vivo.market.name']),
        this._safeShell(targetSerial, ['getprop', 'ro.product.marketname']),
        this._safeShell(targetSerial, ['getprop', 'ro.vendor.oplus.market.name']),
        this._safeShell(targetSerial, ['getprop', 'ro.config.marketing_name']),
        this._safeShell(targetSerial, ['settings', 'get', 'global', 'device_name']),
        this._safeShell(targetSerial, ['getprop', 'ro.product.model']),
        this._safeShell(targetSerial, ['getprop', 'ro.product.brand']),
        this._safeShell(targetSerial, ['getprop', 'ro.product.manufacturer']),
        this._safeShell(targetSerial, ['getprop', 'ro.vivo.device.type']),
        this._safeShell(targetSerial, ['getprop', 'ro.build.characteristics']),
        this._safeShell(targetSerial, ['getprop', 'ro.build.version.sdk']),
        this._safeShell(targetSerial, ['getprop', 'ro.build.version.release']),
        this.resolveIdentity(targetSerial),
        this._safeShell(targetSerial, ['wm', 'size']),
        this._safeShell(targetSerial, ['df', '-k', '/storage/emulated/0']),
        this._safeShell(targetSerial, ['ip', 'route']),
        this._safeShell(targetSerial, ['dumpsys', 'battery']),
      ]);
    }

    const hint = deviceHint && typeof deviceHint === 'object' ? deviceHint : {};
    const brand = _cleanPropValue(brandProp, { allowGeneric: true }).toLowerCase() || String(hint.brand || '').toLowerCase();
    const manufacturer = _cleanPropValue(manufacturerProp, { allowGeneric: true }).toLowerCase() || String(hint.manufacturer || '').toLowerCase();
    const brandLabel = formatBrandLabel(brand, manufacturer) || hint.brandLabel || '';
    const mobileDeviceName =
      resolveMarketName({
        vivoMarket,
        productMarket,
        odmMarket,
        vendorMarket,
        systemMarket,
        oplusMarket,
        oplusMarket2,
        huaweiMarket,
        persistDeviceName,
        deviceName: deviceNameProp,
        bluetoothName,
        modelProp,
        metaModel: hint.model,
        serial: targetSerial,
      }) || targetSerial;
    const product = _cleanPropValue(modelProp, { allowGeneric: true }) || hint.rawModel || '';
    const { widthPixels, heightPixels } = parseWmSizeOutput(wmOut);
    const density = parseWmDensityOutput(wmDensityOut) || parseWmDensityOutput(sfDensity) || Number(hint.density) || 0;
    const deviceType = inferAdbDeviceType({
      vivoDeviceType: devTypeProp,
      characteristics: characteristicsProp,
      marketName: mobileDeviceName,
      model: product || hint.model || '',
      product,
      device: deviceProp || '',
      miuiTablet,
      oplusTablet,
      widthPixels: widthPixels || hint.widthPixels || 0,
      heightPixels: heightPixels || hint.heightPixels || 0,
      density,
    }) || hint.deviceType || 'phone';
    const sdkVer = sdkProp ? parseInt(sdkProp, 10) : (hint.sdkVer || null);
    const androidVersion = _cleanPropValue(releaseProp, { allowGeneric: true }) || hint.androidVersion || '';
    const hardwareId = hardwareIdRaw || hint.hardwareId || '';
    let { totalByte, availableByte } = parseDfStorageOutput(dfOut);
    if (!totalByte && dfDataOut) {
      ({ totalByte, availableByte } = parseDfStorageOutput(dfDataOut));
    }
    if (!totalByte && !batched) {
      const dfData = await this._safeShell(targetSerial, ['df', '-k', '/data']);
      ({ totalByte, availableByte } = parseDfStorageOutput(dfData));
    }
    let wlanIp = parseWlanIpOutput(ipRouteOut);
    if (!wlanIp && AdbManager.classifyTransport(targetSerial) === 'wireless') {
      wlanIp = targetSerial.split(':')[0];
    }
    let { batteryLevel, batteryCharging } = parseBatteryOutput(batteryOut);
    if (batteryLevel === null) {
      ({ batteryLevel, batteryCharging } = await this.getBatteryStatus(targetSerial));
    }

    const formInfo = inferDeviceFormFactor({
      vivoDeviceType: devTypeProp,
      characteristics: characteristicsProp,
      marketName: mobileDeviceName,
      model: product || hint.model || '',
      product,
      device: deviceProp || '',
      miuiTablet,
      oplusTablet,
      widthPixels: widthPixels || hint.widthPixels || 0,
      heightPixels: heightPixels || hint.heightPixels || 0,
      density,
    });
    const resultInfo = {
      mobileDeviceName,
      mobileBrand: brandLabel || brand || manufacturer || 'Android',
      brand,
      brandLabel,
      manufacturer,
      product,
      androidVersion,
      sdkVer,
      deviceType,
      formFactor: formInfo.formFactor,
      foldState: formInfo.foldState,
      widthPixels,
      heightPixels,
      density,
      totalByte,
      availableByte,
      batteryLevel,
      batteryCharging,
      innerRoot: '/storage/emulated/0',
      mobileDeviceId: hardwareId || targetSerial,
      serial: targetSerial,
      hardwareId,
      wlanIp,
      isGenericAdb: true,
      isVivoBrand: isVivoFamilyBrand(brand) || Boolean(hint.pcsuiteInstalled),
      pcsuiteInstalled: hint.pcsuiteInstalled !== undefined ? hint.pcsuiteInstalled : null,
    };
    this._deviceMetaCache.set(targetSerial, {
      ...(this._deviceMetaCache.get(targetSerial) || {}),
      model: resultInfo.mobileDeviceName,
      rawModel: resultInfo.product || resultInfo.mobileDeviceName,
      brand: resultInfo.brand,
      manufacturer: resultInfo.manufacturer,
      brandLabel: resultInfo.brandLabel,
      isVivoBrand: resultInfo.isVivoBrand,
      deviceType: resultInfo.deviceType,
      sdkVer: resultInfo.sdkVer,
      androidVersion: resultInfo.androidVersion,
      pcsuiteInstalled: resultInfo.pcsuiteInstalled,
      widthPixels: resultInfo.widthPixels,
      heightPixels: resultInfo.heightPixels,
      density: resultInfo.density,
      hardwareId: resultInfo.hardwareId,
    });
    return resultInfo;
  }

  /**
   * Prepare USB ADB channel: start vivo pcsuite activity/AdbPortalService, setup forward/reverse ports.
   * @param {string} serial
   * @param {{ token: string, pcName: string, connectionId: string, onLog?: Function }} opts
   * @returns {Promise<{ localPort: number, mappedPorts: Array<{local: number, remote: number}> }>}
   */
  async prepareUsbConnection(serial, { token, pcName, connectionId, onLog }) {
    const log = onLog || (() => {});
    const safePcName = String(pcName || 'PC').replace(/[^\w.-]/g, '-').slice(0, 32) || 'PC';

    const pmPath = await this._safeShell(serial, ['pm', 'path', 'com.vivo.pcsuite']);
    if (!pmPath.includes('package:')) {
      throw new Error('手机未安装 vivo 办公套件组件 (com.vivo.pcsuite)');
    }

    log('info', `[ADB] 拉起手机端活动 vivo.intent.action.PCSUITE_INTENT`);
    try {
      await this.runAdb(
        [
          '-s',
          serial,
          'shell',
          'am',
          'start',
          '-a',
          'vivo.intent.action.PCSUITE_INTENT',
          '-f',
          '268435456',
          '--ei',
          'intent_from',
          '1104',
        ],
        8000
      );
    } catch (err) {
      log('warn', `[ADB] 拉起主界面提示: ${err.message}，继续尝试启动 AdbPortalService`);
    }

    const cleanToken = String(token || '');
    const cleanConnectionId = String(connectionId || '');
    if (/[\0\r\n]/.test(cleanToken) || /[\0\r\n]/.test(cleanConnectionId)) {
      throw new Error('非法 USB 握手参数');
    }
    const baseServiceArgs = [
      '-n',
      'com.vivo.pcsuite/.service.AdbPortalService',
      '--es',
      'from',
      'pc',
      '--es',
      'pc_name',
      safePcName,
      '--es',
      'token',
      cleanToken,
      '--es',
      'user_name',
      '',
      '--es',
      'connectionId',
      cleanConnectionId,
      '--ei',
      'isTransferConnect',
      '0',
    ];
    const buildAmCmd = (subcmd, fgVal) =>
      ['am', subcmd, ...baseServiceArgs, '--ei', 'foreground', String(fgVal)]
        .map((arg) => (/^[A-Za-z0-9_./:-]+$/.test(arg) ? arg : AdbManager._quoteShSingle(arg)))
        .join(' ');

    log('info', `[ADB] 启动 com.vivo.pcsuite/.service.AdbPortalService`);
    let serviceStarted = false;
    try {
      const res = await this.runAdb(['-s', serial, 'shell', buildAmCmd('startservice', 0)], 8000);
      const combined = `${res.stdout}\n${res.stderr}`;
      if (!/Error:|IllegalStateException|Not allowed/i.test(combined)) {
        serviceStarted = true;
      } else {
        log('warn', `[ADB] startservice 返回受限提示，改用前台服务重试: ${combined.trim()}`);
      }
    } catch (err) {
      log('warn', `[ADB] startservice 失败 (${err.message})，尝试前台服务启动`);
    }

    if (!serviceStarted) {
      const resFg = await this.runAdb(['-s', serial, 'shell', buildAmCmd('start-foreground-service', 1)], 8000
      );
      const combinedFg = `${resFg.stdout}\n${resFg.stderr}`;
      if (/Error:/i.test(combinedFg)) {
        throw new Error(`启动 AdbPortalService 失败: ${combinedFg.trim()}`);
      }
    }

    let localPort = 10380;
    let forwarded = false;
    for (let attempt = 0; attempt <= 5; attempt++) {
      try {
        await this.runAdb(['-s', serial, 'forward', `tcp:${localPort}`, 'tcp:10380'], 5000);
        forwarded = true;
        break;
      } catch (err) {
        log('warn', `[ADB] forward tcp:${localPort}->tcp:10380 失败: ${err.message}`);
        localPort += 500;
      }
    }
    if (!forwarded) {
      throw new Error('ADB forward 10380 端口映射失败');
    }

    const mappedPorts = [{ local: localPort, remote: 10380 }];
    const extraForwards = [
      { local: localPort + 1, remote: 10381 },
      { local: localPort + 2, remote: 5678 },
      { local: localPort + 3, remote: 8903 },
    ];
    for (const pair of extraForwards) {
      try {
        await this.runAdb(['-s', serial, 'forward', `tcp:${pair.local}`, `tcp:${pair.remote}`], 4000);
        mappedPorts.push(pair);
      } catch (_) {
        // best-effort auxiliary ports
      }
    }

    for (const rPort of [5679, 8904]) {
      try {
        await this.runAdb(['-s', serial, 'reverse', `tcp:${rPort}`, `tcp:${rPort}`], 4000);
      } catch (_) {
        // best-effort reverse ports
      }
    }

    log('info', `[ADB] 端口映射完成: ${mappedPorts.map((m) => `${m.local}->${m.remote}`).join(', ')}`);
    await new Promise((r) => setTimeout(r, 1200));
    return { localPort, mappedPorts };
  }

  /**
   * Best-effort cleanup of forwarded local TCP ports.
   * @param {string} serial
   * @param {number} [basePort]
   */
  async removeForwards(serial, basePort = 10380) {
    if (!serial) return;
    for (let offset = 0; offset <= 3; offset++) {
      try {
        await this.runAdb(['-s', serial, 'forward', '--remove', `tcp:${basePort + offset}`], 3000);
      } catch (_) {
        // ignore missing forward rules
      }
    }
  }

  /**
   * Pair a wireless ADB device (Android 11+ Developer Options -> Wireless debugging).
   * @param {string} ip
   * @param {number|string} port
   * @param {string} code
   */
  async pairWireless(ip, port, code) {
    const cleanIp = String(ip || '').trim();
    const cleanPort = Number(port);
    const cleanCode = String(code || '').trim();
    if (!cleanIp || !cleanPort || !cleanCode) {
      throw new Error('请填写无线调试 IP、配对端口与 6 位配对码');
    }
    const { stdout, stderr } = await this.runAdb(['pair', `${cleanIp}:${cleanPort}`, cleanCode], 15000);
    const out = `${stdout}\n${stderr}`.trim();
    if (!/successfully paired/i.test(out)) {
      throw new Error(out || '无线 ADB 配对失败');
    }
    return { ok: true, message: out };
  }

  /**
   * Connect to a wireless ADB endpoint (`ip:port`).
   * @param {string} ip
   * @param {number|string} port
   */
  async connectWireless(ip, port) {
    const cleanIp = String(ip || '').trim();
    const cleanPort = Number(port) || 5555;
    if (!cleanIp) {
      throw new Error('请填写无线调试 IP 地址');
    }
    const target = `${cleanIp}:${cleanPort}`;
    const { stdout, stderr } = await this.runAdb(['connect', target], 10000);
    const out = `${stdout}\n${stderr}`.trim();
    if (!/connected to|already connected/i.test(out)) {
      throw new Error(out || `无线 ADB 连接 ${target} 失败`);
    }
    return { ok: true, serial: target, message: out };
  }

  /**
   * Disconnect a wireless ADB endpoint (`ip:port`).
   * @param {string} targetOrIp
   * @param {number|string} [port]
   */
  async disconnectWireless(targetOrIp, port = 5555) {
    const raw = String(targetOrIp || '').trim();
    const target = raw.includes(':') ? raw : (raw ? `${raw}:${Number(port) || 5555}` : '');
    if (!target) {
      throw new Error('请提供要断开的无线 ADB 地址');
    }
    const { stdout, stderr } = await this.runAdb(['disconnect', target], 8000);
    const out = `${stdout}\n${stderr}`.trim();
    return { ok: true, serial: target, message: out || `disconnected ${target}` };
  }

  /**
   * Disconnect all active wireless ADB endpoints (`ip:port` and `._adb-tls-connect._tcp`),
   * leaving USB ADB devices untouched.
   * @param {{ serials?: string[], timeoutMs?: number, includeLiveDevices?: boolean }} [opts]
   */
  async disconnectAllWireless({ serials = [], timeoutMs = 3000, includeLiveDevices = true } = {}) {
    const targets = new Set();
    const addIfWireless = (raw) => {
      const ser = String(raw || '').trim();
      if (ser && AdbManager.classifyTransport(ser) === 'wireless') {
        targets.add(ser);
      }
    };
    if (Array.isArray(serials)) {
      for (const s of serials) addIfWireless(s);
    }
    if (includeLiveDevices) {
      try {
        const { stdout } = await this.runAdb(['devices'], Math.min(2000, timeoutMs));
        for (const rawLine of String(stdout || '').split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || /^List of devices attached/i.test(line)) continue;
          const parts = line.split(/\s+/);
          if (parts.length >= 2 && parts[0]) {
            addIfWireless(parts[0]);
          }
        }
      } catch (_) {
        // ADB may not be installed or running during exit; still try known serials
      }
    }
    const list = [...targets];
    if (!list.length) {
      return { ok: true, disconnected: [], failed: [] };
    }
    const disconnected = [];
    const failed = [];
    const results = await Promise.allSettled(
      list.map((ser) => this.runAdb(['disconnect', ser], timeoutMs).then(() => ser))
    );
    results.forEach((res, idx) => {
      const ser = list[idx];
      if (res.status === 'fulfilled') disconnected.push(ser);
      else failed.push(ser);
    });
    return { ok: true, disconnected, failed };
  }

  /**
   * Switch a USB-connected ADB device into TCP/IP mode on the specified port.
   * @param {string} serial
   * @param {number} [port]
   */
  async enableTcpip(serial, port = 5555) {
    if (!serial) throw new Error('缺少 ADB 设备序列号');
    const cleanPort = Number(port) || 5555;
    const { stdout, stderr } = await this.runAdb(['-s', serial, 'tcpip', String(cleanPort)], 8000);
    return { ok: true, port: cleanPort, message: `${stdout}\n${stderr}`.trim() };
  }

  /**
   * Escape a string for safe embedding inside POSIX single quotes in `adb shell`.
   * @param {string} value
   * @returns {string}
   */
  static _quoteShSingle(value) {
    return `'${String(value).replace(/'/g, "'\\''")}'`;
  }

  /**
   * Parse `stat -L -c '%F\t%s\t%Y\t%n'` directory listing output into file-manager item objects.
   * @param {string} stdout
   * @param {string} physicalDir
   * @param {{ showHidden?: boolean }} [opts]
   * @returns {Array<object>}
   */
  static parseStatDirOutput(stdout, physicalDir, { showHidden = false } = {}) {
    const cleanDir = String(physicalDir || '').trim().replace(/\/+$/, '') || '/';
    const items = [];
    for (const rawLine of String(stdout || '').split(/\r?\n/)) {
      if (!rawLine) continue;
      const parts = rawLine.split('\t');
      if (parts.length < 4) continue;
      const fileType = parts[0].trim().toLowerCase();
      const sizeStr = parts[1];
      const mtimeSecStr = parts[2];
      const fileName = parts.slice(3).join('\t');
      if (!fileName || fileName === '.' || fileName === '..' || fileName.includes('/')) continue;
      if (!showHidden && fileName.startsWith('.')) continue;
      const isDirectory = fileType === 'directory';
      const fileSize = isDirectory ? 0 : Math.max(0, Number(sizeStr) || 0);
      const date = Math.max(0, Number(mtimeSecStr) || 0) * 1000;
      const savePath = cleanDir === '/' ? `/${fileName}` : `${cleanDir}/${fileName}`;
      items.push({
        fileName,
        savePath,
        fileSize,
        date,
        isDirectory,
        isLivePhoto: false,
        source: 'adb',
      });
    }
    return items;
  }

  /**
   * List a directory directly on the device filesystem via ADB (`stat -L`), bypassing Android MediaStore lag.
   * @param {string} serial
   * @param {string} physicalDir
   * @param {{ timeoutMs?: number, showHidden?: boolean }} [opts]
   * @returns {Promise<Array<object>>}
   */
  async listDirectory(serial, physicalDir, { timeoutMs = 10000, showHidden = false } = {}) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const cleanDir = _assertSafeStoragePath(physicalDir);
    const esc = AdbManager._quoteShSingle(cleanDir);
    const cmd = showHidden
      ? `cd ${esc} 2>/dev/null || exit 2; set -- .[!.]* ..?* *; stat -L -c '%F\t%s\t%Y\t%n' -- "$@" 2>/dev/null || true`
      : `cd ${esc} 2>/dev/null || exit 2; set -- *; [ "$1" = "*" ] && [ ! -e "$1" ] && exit 0; stat -L -c '%F\t%s\t%Y\t%n' -- "$@" 2>/dev/null || true`;
    const { stdout } = await this.runAdb(['-s', targetSerial, 'shell', cmd], timeoutMs);
    return AdbManager.parseStatDirOutput(stdout, cleanDir, { showHidden });
  }

  /**
   * Trigger Android MediaProvider scan on a physical path via ADB (best-effort, never throws).
   * @param {string} serial
   * @param {string} physicalDir
   * @param {{ timeoutMs?: number }} [opts]
   * @returns {Promise<{ ok: boolean, stdout?: string, error?: string }>}
   */
  async scanMediaPath(serial, physicalDir, { timeoutMs = 8000 } = {}) {
    const targetSerial = String(serial || '').trim();
    const cleanDir = String(physicalDir || '').trim();
    if (!targetSerial || !cleanDir.startsWith('/') || /[\0\r\n]/.test(cleanDir)) {
      return { ok: false, error: '无效的设备或路径参数' };
    }
    try {
      const { stdout } = await this.runAdb(
        ['-s', targetSerial, 'shell', `content call --uri content://media --method scan_file --arg ${AdbManager._quoteShSingle(cleanDir)}`],
        timeoutMs
      );
      return { ok: true, stdout: stdout.trim() };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  static parseStatFindOutput(stdout) {
    const items = [];
    for (const rawLine of String(stdout || '').split(/\r?\n/)) {
      if (!rawLine) continue;
      const parts = rawLine.split('\t');
      if (parts.length < 4) continue;
      const fileType = parts[0].trim().toLowerCase();
      const sizeStr = parts[1];
      const mtimeSecStr = parts[2];
      const fullPath = parts.slice(3).join('\t').trim();
      if (!fullPath || !fullPath.startsWith('/')) continue;
      const fileName = path.posix.basename(fullPath);
      if (!fileName || fileName.startsWith('.')) continue;
      const isDirectory = fileType === 'directory';
      items.push({
        fileName,
        savePath: fullPath,
        fileSize: isDirectory ? 0 : Math.max(0, Number(sizeStr) || 0),
        date: Math.max(0, Number(mtimeSecStr) || 0) * 1000,
        isDirectory,
        isLivePhoto: false,
        source: 'adb',
      });
    }
    return items;
  }

  async statPath(serial, physicalPath, { timeoutMs = 5000 } = {}) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const clean = _assertSafeStoragePath(physicalPath);
    try {
      const { stdout } = await this.runAdb(
        ['-s', targetSerial, 'shell', `stat -L -c '%F\t%s\t%Y\t%n' -- ${AdbManager._quoteShSingle(clean)}`],
        timeoutMs
      );
      const line = String(stdout || '').split(/\r?\n/).find((l) => l.includes('\t')) || '';
      const parts = line.split('\t');
      if (parts.length < 4) return { exists: false, isDirectory: false, size: 0, mtimeMs: 0 };
      const isDirectory = parts[0].trim().toLowerCase() === 'directory';
      return {
        exists: true,
        isDirectory,
        size: isDirectory ? 0 : Math.max(0, Number(parts[1]) || 0),
        mtimeMs: Math.max(0, Number(parts[2]) || 0) * 1000,
      };
    } catch (_) {
      return { exists: false, isDirectory: false, size: 0, mtimeMs: 0 };
    }
  }

  async listCategoryFiles(serial, type, innerRoot = '/storage/emulated/0', limit = 500) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const root = _assertSafeStoragePath(innerRoot || '/storage/emulated/0');
    const safeLimit = Math.max(10, Math.min(20000, Number(limit) || 500));

    if (type === 'REQUEST_POSTS_IMAGELIST' || type === 'REQUEST_POSTS_VIDEOLIST') {
      const isVideo = type === 'REQUEST_POSTS_VIDEOLIST';
      const uri = isVideo ? 'content://media/external/video/media' : 'content://media/external/images/media';
      const keys = isVideo
        ? ['_id', '_display_name', 'bucket_display_name', '_data', '_size', 'date_modified', 'width', 'height', 'duration', 'mime_type']
        : ['_id', '_display_name', 'bucket_display_name', '_data', '_size', 'date_modified', 'width', 'height', 'mime_type'];
      const cmd = `content query --uri ${uri} --projection ${keys.join(':')} --sort 'date_modified DESC' | head -n ${safeLimit + 20}`;
      try {
        const bufLimit = safeLimit > 1000 ? 16 * 1024 * 1024 : 2 * 1024 * 1024;
        const { stdout } = await this.runAdb(['-s', targetSerial, 'shell', cmd], 25000, bufLimit);
        const rows = parseContentQueryOutput(stdout, keys);
        const items = [];
        for (const r of rows) {
          const dataPath = String(r._data || '').trim();
          if (!dataPath || (!dataPath.startsWith('/storage/') && !dataPath.startsWith('/sdcard/'))) continue;
          const fileName = String(r._display_name || path.posix.basename(dataPath)).trim();
          if (!fileName || fileName.startsWith('.') || fileName.startsWith('.trashed-')) continue;
          if (/\/\.[^/]+/.test(dataPath)) continue;
          const mtimeSec = Number(r.date_modified) || 0;
          items.push({
            fileName,
            savePath: dataPath,
            fileSize: Math.max(0, Number(r._size) || 0),
            date: mtimeSec > 1e12 ? mtimeSec : mtimeSec * 1000,
            isDirectory: false,
            isLivePhoto: false,
            bucketName: String(r.bucket_display_name || path.posix.basename(path.posix.dirname(dataPath)) || '').trim(),
            width: Math.max(0, Number(r.width) || 0),
            height: Math.max(0, Number(r.height) || 0),
            duration: isVideo ? Math.max(0, Number(r.duration) || 0) : 0,
            mimeType: String(r.mime_type || '').trim(),
            mediaId: String(r._id || '').trim(),
            mediaType: isVideo ? 'video' : 'image',
            source: 'adb-mediastore',
          });
          if (items.length >= safeLimit) break;
        }
        if (items.length > 0) return items;
      } catch (_) {
        // Fallback to filesystem find below
      }
    }

    const extGroups = {
      REQUEST_POSTS_IMAGELIST: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'bmp', 'dng'],
      REQUEST_POSTS_VIDEOLIST: ['mp4', 'mkv', 'mov', 'avi', 'webm', '3gp', 'flv', 'ts'],
      REQUEST_POSTS_AUDIOLIST: ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'opus', 'flac', 'amr'],
      REQUEST_POSTS_DOCSLIST: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'vcf', 'zip', 'rar', 'apk'],
    };
    const escRoot = AdbManager._quoteShSingle(root);
    let findExpr = '';
    if (type === 'REQUEST_POSTS_ONE_MOTH_LIST') {
      findExpr = `find ${escRoot} -maxdepth 5 -type f ! -path '*/Android/*' ! -name '.*' -mtime -30`;
    } else {
      const exts = extGroups[type] || extGroups.REQUEST_POSTS_IMAGELIST;
      const nameCond = exts.map((e) => `-iname '*.${e}'`).join(' -o ');
      findExpr = `find ${escRoot} -maxdepth 6 -type f ! -path '*/Android/*' ! -name '.*' \\( ${nameCond} \\)`;
    }
    const cmd = `${findExpr} 2>/dev/null | head -n ${Math.max(10, Math.min(5000, Number(limit) || 500))} | while IFS= read -r f; do stat -L -c '%F\t%s\t%Y\t%n' -- "$f" 2>/dev/null; done`;
    const { stdout } = await this.runAdb(['-s', targetSerial, 'shell', cmd], 25000, 8 * 1024 * 1024);
    return AdbManager.parseStatFindOutput(stdout);
  }

  /**
   * Supplement MediaStore album listings by scanning real DCIM and Pictures subtrees.
   * Catches unindexed files/subfolders that show up in File Manager but are missing from MediaStore.
   */
  async scanAlbumFilesystemDirs(serial, type, innerRoot = '/storage/emulated/0', limit = 10000) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) return [];
    if (type !== 'REQUEST_POSTS_IMAGELIST' && type !== 'REQUEST_POSTS_VIDEOLIST') return [];
    const isVideo = type === 'REQUEST_POSTS_VIDEOLIST';
    const root = _assertSafeStoragePath(innerRoot || '/storage/emulated/0');
    const safeLimit = Math.max(50, Math.min(20000, Number(limit) || 10000));
    const exts = isVideo
      ? ['mp4', 'mkv', 'mov', 'avi', 'webm', '3gp', 'flv', 'ts']
      : ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'bmp', 'dng'];
    const nameCond = exts.map((e) => `-iname '*.${e}'`).join(' -o ');
    const escDcim = AdbManager._quoteShSingle(`${root}/DCIM`);
    const escPictures = AdbManager._quoteShSingle(`${root}/Pictures`);
    const cmd =
      `for d in ${escDcim} ${escPictures}; do ` +
      `[ -d "$d" ] || continue; ` +
      `find "$d" -maxdepth 6 -type f ! -path '*/.*' ! -name '.*' ! -path '*/vivogallery/trash/*' ! -path '*/cache/*' \\( ${nameCond} \\) -exec stat -L -c '%s\t%Y\t%n' {} + 2>/dev/null; ` +
      `done | head -n ${safeLimit}`;
    const { stdout } = await this.runAdb(['-s', targetSerial, 'shell', cmd], 25000, 16 * 1024 * 1024);
    const items = [];
    for (const rawLine of String(stdout || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const firstTab = line.indexOf('\t');
      const secondTab = firstTab >= 0 ? line.indexOf('\t', firstTab + 1) : -1;
      if (firstTab < 0 || secondTab < 0) continue;
      const size = Math.max(0, Number(line.slice(0, firstTab)) || 0);
      const mtimeSec = Number(line.slice(firstTab + 1, secondTab)) || 0;
      const savePath = line.slice(secondTab + 1).trim();
      if (!savePath || !savePath.startsWith('/')) continue;
      const fileName = path.posix.basename(savePath);
      if (!fileName || fileName.startsWith('.') || fileName.startsWith('.trashed-')) continue;
      items.push({
        fileName,
        savePath,
        fileSize: size,
        date: mtimeSec > 1e12 ? mtimeSec : mtimeSec * 1000,
        isDirectory: false,
        isLivePhoto: false,
        bucketName: path.posix.basename(path.posix.dirname(savePath)) || '',
        width: 0,
        height: 0,
        duration: 0,
        mediaType: isVideo ? 'video' : 'image',
        source: 'adb-fs',
      });
    }
    return items;
  }

  async searchFiles(serial, keyword, innerRoot = '/storage/emulated/0', limit = 150) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const kw = String(keyword || '').trim().replace(/[*?\[\]\\'"]/g, '');
    if (!kw) return [];
    const root = _assertSafeStoragePath(innerRoot || '/storage/emulated/0');
    const escRoot = AdbManager._quoteShSingle(root);
    const escPat = AdbManager._quoteShSingle(`*${kw}*`);
    const cmd = `find ${escRoot} -maxdepth 6 ! -path '*/Android/data/*' ! -name '.*' -iname ${escPat} 2>/dev/null | head -n ${Math.max(10, Math.min(300, Number(limit) || 150))} | while IFS= read -r f; do stat -L -c '%F\t%s\t%Y\t%n' -- "$f" 2>/dev/null; done`;
    const { stdout } = await this.runAdb(['-s', targetSerial, 'shell', cmd], 20000);
    return AdbManager.parseStatFindOutput(stdout);
  }

  async mkdir(serial, physicalPath) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const safe = _assertSafeStoragePath(physicalPath);
    await this.runAdb(['-s', targetSerial, 'shell', `mkdir -p -- ${AdbManager._quoteShSingle(safe)}`], 8000);
    return { ok: true, path: safe };
  }

  async renamePath(serial, oldPath, newPath) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const safeOld = _assertSafeStoragePath(oldPath);
    const safeNew = _assertSafeStoragePath(newPath);
    await this.runAdb(
      ['-s', targetSerial, 'shell', `mv -- ${AdbManager._quoteShSingle(safeOld)} ${AdbManager._quoteShSingle(safeNew)}`],
      10000
    );
    return { ok: true, oldPath: safeOld, newPath: safeNew };
  }

  async deletePaths(serial, paths) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean).map(_assertSafeStoragePath);
    if (!list.length) throw new Error('缺少要删除的路径');
    for (const p of list) {
      const clean = p.replace(/\/+$/, '');
      if (
        clean === '/storage' ||
        clean === '/storage/emulated' ||
        clean === '/storage/self' ||
        clean === '/storage/emulated/0' ||
        clean === '/sdcard' ||
        clean === '/storage/self/primary' ||
        clean === '/mnt/sdcard' ||
        /^\/storage\/[^/]+$/.test(clean)
      ) {
        throw new Error(`出于安全保护，禁止删除存储根目录: ${clean}`);
      }
    }
    const quoted = list.map((p) => AdbManager._quoteShSingle(p)).join(' ');
    await this.runAdb(['-s', targetSerial, 'shell', `rm -rf -- ${quoted}`], 15000);
    return { ok: true, deleted: list };
  }

  async pushFile(serial, localPath, remotePath, timeoutMs = 0) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const safeRemote = _assertSafeStoragePath(remotePath);
    await this.runAdb(['-s', targetSerial, 'push', localPath, safeRemote], timeoutMs);
    return { ok: true, remotePath: safeRemote };
  }

  async pullPath(serial, remotePath, localPath, timeoutMs = 0) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const safeRemote = _assertSafeStoragePath(remotePath);
    await this.runAdb(['-s', targetSerial, 'pull', safeRemote, localPath], timeoutMs);
    return { ok: true, remotePath: safeRemote, localPath };
  }

  spawnFileReadStream(serial, remotePath) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const safeRemote = _assertSafeStoragePath(remotePath);
    return spawn(this.adbPath, ['-s', targetSerial, 'exec-out', `cat ${AdbManager._quoteShSingle(safeRemote)}`], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  spawnFileRangeStream(serial, remotePath, startByte, lengthBytes) {
    const targetSerial = String(serial || '').trim();
    if (!targetSerial) throw new Error('缺少 ADB 设备序列号');
    const safeRemote = _assertSafeStoragePath(remotePath);
    const start = Math.max(0, Math.floor(Number(startByte) || 0));
    const len = Math.max(1, Math.floor(Number(lengthBytes) || 1));
    const bs = 4096;
    const skipBlocks = Math.floor(start / bs);
    const offsetInFirst = start - skipBlocks * bs;
    const countBlocks = Math.max(1, Math.ceil((offsetInFirst + len) / bs));
    const cmd = `dd if=${AdbManager._quoteShSingle(safeRemote)} bs=${bs} skip=${skipBlocks} count=${countBlocks} 2>/dev/null`;
    const child = spawn(this.adbPath, ['-s', targetSerial, 'exec-out', cmd], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { child, offsetInFirst, lengthBytes: len };
  }

  async getBatteryStatus(serial) {
    const target = String(serial || '').trim();
    if (!target) return { batteryLevel: null, batteryCharging: false };
    const out = await this._safeShell(target, ['dumpsys', 'battery']);
    const parsed = parseBatteryOutput(out);
    if (parsed.batteryLevel !== null) return parsed;
    const capRaw = String((await this._safeShell(target, ['cat', '/sys/class/power_supply/battery/capacity'])) || '').trim();
    const capMatch = capRaw.match(/^(\d{1,3})$/);
    if (!capMatch) return parsed;
    const batteryLevel = Math.max(0, Math.min(100, parseInt(capMatch[1], 10)));
    const statusRaw = String((await this._safeShell(target, ['cat', '/sys/class/power_supply/battery/status'])) || '').trim();
    const batteryCharging = /^(charging|full)$/i.test(statusRaw);
    return { batteryLevel, batteryCharging };
  }

  async getStylusStatus(serial) {
    const target = String(serial || '').trim();
    if (!target) return null;
    const cmd = [
      'echo "name=$(settings get global vivo_stylus_name 2>/dev/null)"',
      'echo "addr=$(settings get global vivo_stylus_address 2>/dev/null)"',
      'echo "state=$(settings get global stylus_connect_state 2>/dev/null)"',
      'echo "has=$(settings get global has_vivo_stylus_connected 2>/dev/null)"',
      'echo "typeId=$(settings get global stylus_type_id 2>/dev/null)"',
      'echo "fw=$(settings get global stylus_software_version 2>/dev/null)"',
      'echo "minBat=$(settings get global pen_daily_min_battery 2>/dev/null)"',
      'echo "bat=$(getprop sys.pan.bat_level 2>/dev/null)"',
      'echo "batInfo=$(getprop sys.pan.bat_info 2>/dev/null)"',
      'echo "txEn=$(getprop sys.pad.tx_en 2>/dev/null)"',
    ].join('; ');
    const out = await this._safeShell(target, [cmd]);
    return parseStylusOutput(out);
  }

  async listMdnsConnectServices({ timeoutMs = 1200 } = {}) {
    try {
      const { stdout } = await this.runAdb(['mdns', 'services'], 2000);
      const parsed = parseAdbMdnsServices(stdout);
      if (parsed.length > 0) return parsed;
    } catch (_) {
      // Windows bundled adb_41 often lacks Bonjour; fall back to pure-Node UDP mDNS
    }
    if (typeof this._discoverMdnsUdp === 'function') {
      return this._discoverMdnsUdp({ timeoutMs });
    }
    return discoverMdnsConnectServicesUdp({ timeoutMs });
  }

  /**
   * Find best matching online ADB device for a slot/IP/model.
   * When one physical device exposes both USB and wireless transports, the wired transport is
   * preferred unless `preferTransport === 'wireless'`; an explicit `serial` is honored as-is.
   * @param {Array<object>} devices
   * @param {{ slot?: string, ip?: string, model?: string, product?: string, serial?: string, preferTransport?: string }} criteria
   */
  findMatchingDevice(
    devices,
    { slot = '', ip = '', model = '', product = '', serial = '', preferTransport = '' } = {}
  ) {
    const online = (devices || []).filter((d) => d && d.state === 'device');
    if (!online.length) return null;
    if (serial) {
      const exact = online.find((d) => d.serial === serial);
      if (exact) return exact;
    }
    let anchor = null;
    if (ip) {
      anchor = online.find((d) => String(d.serial || '').startsWith(`${ip}:`)) || null;
    }
    if (!anchor && slot) {
      const sLower = String(slot).toLowerCase();
      const baseType = sLower === 'pad' || sLower.startsWith('pad-') || sLower.startsWith('pad_') ? 'pad' : 'phone';
      anchor = online.find((d) => d.deviceType === slot || d.deviceType === baseType) || null;
    }
    if (!anchor && (model || product)) {
      const targetModel = String(model || product).toLowerCase();
      anchor = online.find((d) => String(d.model || '').toLowerCase().includes(targetModel)) || null;
    }
    if (!anchor) return null;

    // Prefer the wired transport of the same physical device (shared hardwareId).
    const hardwareId = String(anchor.hardwareId || '');
    if (!hardwareId) return anchor;
    const group = online.filter((d) => String(d.hardwareId || '') === hardwareId);
    if (preferTransport === 'wireless') {
      return group.find((d) => d.transport === 'wireless') || group.find((d) => d.transport === 'usb') || anchor;
    }
    return group.find((d) => d.transport === 'usb') || group.find((d) => d.transport === 'wireless') || anchor;
  }
}

module.exports = {
  AdbManager,
  BRAND_DISPLAY_NAMES,
  formatBrandLabel,
  isVivoFamilyBrand,
  resolveMarketName,
  isPadModelHint,
  inferAdbDeviceType,
  inferDeviceFormFactor,
  parseWmSizeOutput,
  parseWmDensityOutput,
  parseDfStorageOutput,
  parseWlanIpOutput,
  parseBatteryOutput,
  parseStylusOutput,
  parseAdbMdnsServices,
  extractHardwareIdFromMdnsName,
  buildMdnsPtrQuery,
  parseMdnsResponsePacket,
  extractMdnsConnectServices,
  getMdnsIpv4Interfaces,
  discoverMdnsConnectServicesUdp,
  MdnsAdbWatcher,
  parseContentQueryOutput,
};
