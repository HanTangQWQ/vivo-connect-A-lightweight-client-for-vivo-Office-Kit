'use strict';

const crypto = require('crypto');

const EVIOCGRAB = 0x40044590;
const TOUCH_GUARD_DEVICE_DEX_PATH = '/data/local/tmp/vivo-touch-guard.dex';
const TOUCH_GUARD_READY_PREFIX = '__VIVO_TOUCH_GUARD_READY__';
const SAFE_EVENT_PATH_RE = /^\/dev\/input\/event\d+$/;

let cachedEvdevGrabDex = null;

/**
 * Parse internal touchscreen `/dev/input/eventN` device paths from `dumpsys input`.
 * Skips EXTERNAL and VIRTUAL input devices so keyboards/mice/gamepads/scrcpy stay untouched.
 * @param {string} dumpsysInputOut
 * @returns {string[]}
 */
function parseTouchscreenEventPaths(dumpsysInputOut) {
  const lines = String(dumpsysInputOut || '').split(/\r?\n/);
  const result = [];
  const seen = new Set();

  let inDevice = false;
  let classes = '';
  let eventPath = '';

  const flush = () => {
    if (!inDevice) return;
    const hasTouch = /\bTOUCH(?:_MT)?\b/i.test(classes);
    const isExternalOrVirtual = /\b(?:EXTERNAL|VIRTUAL)\b/i.test(classes);
    if (hasTouch && !isExternalOrVirtual && SAFE_EVENT_PATH_RE.test(eventPath) && !seen.has(eventPath)) {
      seen.add(eventPath);
      result.push(eventPath);
    }
    classes = '';
    eventPath = '';
  };

  for (const line of lines) {
    if (/^\s*\d+:\s+.+$/.test(line)) {
      flush();
      inDevice = true;
      continue;
    }
    if (!inDevice) continue;
    if (/^\s*Input Reader State:/i.test(line) || /^\s*Input Dispatcher State:/i.test(line)) {
      flush();
      inDevice = false;
      continue;
    }
    const clsMatch = line.match(/^\s*Classes:\s*(.+)$/i);
    if (clsMatch) {
      classes = clsMatch[1].trim();
      continue;
    }
    const pathMatch = line.match(/^\s*Path:\s*(\/dev\/input\/event\d+)\s*$/);
    if (pathMatch) {
      eventPath = pathMatch[1].trim();
    }
  }
  flush();
  return result;
}

function writeUleb128(arr, value) {
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    arr.push(b);
  } while (v !== 0);
}

function writeSleb128(arr, value) {
  let v = value | 0;
  let more = true;
  while (more) {
    let b = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
      more = false;
    } else {
      b |= 0x80;
    }
    arr.push(b);
  }
}

function adler32(buf, start = 0) {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = start; i < buf.length; i += 1) {
    a = (a + buf[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function compareUtf16(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function align4(n) {
  return (n + 3) & ~3;
}

/**
 * Assemble a minimal valid DEX v035 defining `LEvdevGrab;` with `public static void main(String[] args)`.
 * Opens each `/dev/input/eventN` passed in `args`, calls `android.system.Os.ioctlInt(fd, EVIOCGRAB)`,
 * keeps the FileInputStream references alive in `EvdevGrab.keep`, prints
 * `__VIVO_TOUCH_GUARD_READY__:<count>`, and blocks on `System.in.read()`.
 * Exiting on normal input returns 0; EOF (PC crash / ADB drop) exits 2 so the wrapper shell wakes the display.
 * @returns {Buffer}
 */
function buildEvdevGrabDex() {
  if (cachedEvdevGrabDex) return cachedEvdevGrabDex;

  const readyStr = `${TOUCH_GUARD_READY_PREFIX}:`;

  const stringSet = new Set([
    '<init>',
    'I',
    'LEvdevGrab;',
    'Landroid/system/Os;',
    'Ljava/io/FileDescriptor;',
    'Ljava/io/FileInputStream;',
    'Ljava/io/InputStream;',
    'Ljava/io/PrintStream;',
    'Ljava/lang/Object;',
    'Ljava/lang/String;',
    'Ljava/lang/System;',
    'V',
    'VI',
    'VL',
    '[Ljava/io/FileInputStream;',
    '[Ljava/lang/String;',
    'exit',
    'flush',
    'getFD',
    'in',
    'ioctlInt',
    'keep',
    'main',
    'out',
    'print',
    'println',
    'read',
    readyStr,
    'IL',
    'ILI',
    'L',
  ]);
  const strings = Array.from(stringSet).sort(compareUtf16);
  const sIdx = (s) => {
    const i = strings.indexOf(s);
    if (i < 0) throw new Error(`Missing string in DEX table: ${s}`);
    return i;
  };

  const types = [
    'I',
    'LEvdevGrab;',
    'Landroid/system/Os;',
    'Ljava/io/FileDescriptor;',
    'Ljava/io/FileInputStream;',
    'Ljava/io/InputStream;',
    'Ljava/io/PrintStream;',
    'Ljava/lang/Object;',
    'Ljava/lang/String;',
    'Ljava/lang/System;',
    'V',
    '[Ljava/io/FileInputStream;',
    '[Ljava/lang/String;',
  ].sort((a, b) => sIdx(a) - sIdx(b));
  const tIdx = (t) => {
    const i = types.indexOf(t);
    if (i < 0) throw new Error(`Missing type in DEX table: ${t}`);
    return i;
  };

  // Unique parameter lists that need type_list items
  const protoDefs = [
    { shorty: 'I', ret: 'I', params: [] },
    { shorty: 'ILI', ret: 'I', params: ['Ljava/io/FileDescriptor;', 'I'] },
    { shorty: 'L', ret: 'Ljava/io/FileDescriptor;', params: [] },
    { shorty: 'V', ret: 'V', params: [] },
    { shorty: 'VI', ret: 'V', params: ['I'] },
    { shorty: 'VL', ret: 'V', params: ['Ljava/lang/String;'] },
    { shorty: 'VL', ret: 'V', params: ['[Ljava/lang/String;'] },
  ];
  protoDefs.sort((a, b) => {
    const rt = tIdx(a.ret) - tIdx(b.ret);
    if (rt !== 0) return rt;
    const minLen = Math.min(a.params.length, b.params.length);
    for (let i = 0; i < minLen; i += 1) {
      const pt = tIdx(a.params[i]) - tIdx(b.params[i]);
      if (pt !== 0) return pt;
    }
    return a.params.length - b.params.length;
  });
  const pIdx = (ret, params) => {
    const i = protoDefs.findIndex(
      (p) => p.ret === ret && p.params.length === params.length && p.params.every((x, k) => x === params[k])
    );
    if (i < 0) throw new Error(`Missing proto: (${params.join(',')})${ret}`);
    return i;
  };

  const fieldDefs = [
    { cls: 'LEvdevGrab;', type: 'Ljava/lang/Object;', name: 'keep' },
    { cls: 'Ljava/lang/System;', type: 'Ljava/io/InputStream;', name: 'in' },
    { cls: 'Ljava/lang/System;', type: 'Ljava/io/PrintStream;', name: 'out' },
  ];
  fieldDefs.sort((a, b) => {
    const c = tIdx(a.cls) - tIdx(b.cls);
    if (c !== 0) return c;
    const n = sIdx(a.name) - sIdx(b.name);
    if (n !== 0) return n;
    return tIdx(a.type) - tIdx(b.type);
  });
  const fIdx = (cls, name) => {
    const i = fieldDefs.findIndex((f) => f.cls === cls && f.name === name);
    if (i < 0) throw new Error(`Missing field: ${cls}.${name}`);
    return i;
  };

  const methodDefs = [
    { cls: 'LEvdevGrab;', name: 'main', ret: 'V', params: ['[Ljava/lang/String;'] },
    { cls: 'Landroid/system/Os;', name: 'ioctlInt', ret: 'I', params: ['Ljava/io/FileDescriptor;', 'I'] },
    { cls: 'Ljava/io/FileInputStream;', name: '<init>', ret: 'V', params: ['Ljava/lang/String;'] },
    { cls: 'Ljava/io/FileInputStream;', name: 'getFD', ret: 'Ljava/io/FileDescriptor;', params: [] },
    { cls: 'Ljava/io/InputStream;', name: 'read', ret: 'I', params: [] },
    { cls: 'Ljava/io/PrintStream;', name: 'flush', ret: 'V', params: [] },
    { cls: 'Ljava/io/PrintStream;', name: 'print', ret: 'V', params: ['Ljava/lang/String;'] },
    { cls: 'Ljava/io/PrintStream;', name: 'println', ret: 'V', params: ['I'] },
    { cls: 'Ljava/lang/System;', name: 'exit', ret: 'V', params: ['I'] },
  ];
  methodDefs.sort((a, b) => {
    const c = tIdx(a.cls) - tIdx(b.cls);
    if (c !== 0) return c;
    const n = sIdx(a.name) - sIdx(b.name);
    if (n !== 0) return n;
    return pIdx(a.ret, a.params) - pIdx(b.ret, b.params);
  });
  const mIdx = (cls, name) => {
    const i = methodDefs.findIndex((m) => m.cls === cls && m.name === name);
    if (i < 0) throw new Error(`Missing method: ${cls}.${name}`);
    return i;
  };

  // Build Dalvik bytecode for EvdevGrab.main(String[] args)
  // regs=8 (v0..v6 locals, v7=args), ins=1, outs=2
  const insns = [
    0x7021,                                     // 00: array-length v0, v7
    0x0123, tIdx('[Ljava/io/FileInputStream;'), // 01: new-array v1, v0, FileInputStream[]
    0x0169, fIdx('LEvdevGrab;', 'keep'),        // 03: sput-object v1, EvdevGrab.keep
    0x0212,                                     // 05: const/4 v2, 0   (i = 0)
    0x0312,                                     // 06: const/4 v3, 0   (grabbed = 0)
    // loop (0x07):
    0x0235, 0x001c,                             // 07: if-ge v2, v0, +0x1c (-> 0x23)
    // try_start (0x09):
    0x0446, 0x0207,                             // 09: aget-object v4, v7, v2
    0x0522, tIdx('Ljava/io/FileInputStream;'),  // 0b: new-instance v5, FileInputStream
    0x2070, mIdx('Ljava/io/FileInputStream;', '<init>'), 0x0045, // 0d: invoke-direct {v5, v4}, <init>
    0x106e, mIdx('Ljava/io/FileInputStream;', 'getFD'), 0x0005,  // 10: invoke-virtual {v5}, getFD
    0x060c,                                     // 13: move-result-object v6
    0x0414, EVIOCGRAB & 0xffff, (EVIOCGRAB >>> 16) & 0xffff,     // 14: const v4, 0x40044590
    0x2071, mIdx('Landroid/system/Os;', 'ioctlInt'), 0x0046,     // 17: invoke-static {v6, v4}, Os.ioctlInt
    0x054d, 0x0201,                             // 1a: aput-object v5, v1, v2
    0x03d8, 0x0103,                             // 1c: add-int/lit8 v3, v3, 1
    // try_end (0x1e):
    0x0228,                                     // 1e: goto +2 (-> 0x20)
    // catch_all (0x1f):
    0x040d,                                     // 1f: move-exception v4
    // next (0x20):
    0x02d8, 0x0102,                             // 20: add-int/lit8 v2, v2, 1
    0xe528,                                     // 22: goto -0x1b (-> 0x07)
    // after_loop (0x23):
    0x0662, fIdx('Ljava/lang/System;', 'out'),  // 23: sget-object v6, System.out
    0x041a, sIdx(readyStr),                     // 25: const-string v4, "__VIVO_TOUCH_GUARD_READY__:"
    0x206e, mIdx('Ljava/io/PrintStream;', 'print'), 0x0046,      // 27: print(v4)
    0x206e, mIdx('Ljava/io/PrintStream;', 'println'), 0x0036,    // 2a: println(v3)
    0x106e, mIdx('Ljava/io/PrintStream;', 'flush'), 0x0006,      // 2d: flush()
    0x0662, fIdx('Ljava/lang/System;', 'in'),   // 30: sget-object v6, System.in
    0x106e, mIdx('Ljava/io/InputStream;', 'read'), 0x0006,       // 32: read()
    0x040a,                                     // 35: move-result v4
    0x043b, 0x0006,                             // 36: if-gez v4, +6 (-> 0x3c)
    0x2412,                                     // 38: const/4 v4, 2
    0x1071, mIdx('Ljava/lang/System;', 'exit'), 0x0004,          // 39: System.exit(2)
    0x000e,                                     // 3c: return-void
  ];

  // Build fixed-size index tables layout
  const HEADER_SIZE = 112;
  const stringIdsOff = HEADER_SIZE;
  const typeIdsOff = stringIdsOff + strings.length * 4;
  const protoIdsOff = typeIdsOff + types.length * 4;
  const fieldIdsOff = protoIdsOff + protoDefs.length * 12;
  const methodIdsOff = fieldIdsOff + fieldDefs.length * 8;
  const classDefsOff = methodIdsOff + methodDefs.length * 8;
  const dataOff = classDefsOff + 32; // 1 class_def

  const chunks = [];
  let cursor = dataOff;
  const pushBytes = (buf) => {
    const off = cursor;
    chunks.push(buf);
    cursor += buf.length;
    return off;
  };
  const padTo4 = () => {
    const aligned = align4(cursor);
    if (aligned > cursor) {
      pushBytes(Buffer.alloc(aligned - cursor));
    }
  };

  // 1. TYPE_LIST items (4-byte aligned)
  const protoParamOffs = new Map();
  const typeListStart = cursor;
  let typeListCount = 0;
  for (const p of protoDefs) {
    if (p.params.length === 0) continue;
    const key = p.params.join(',');
    if (protoParamOffs.has(key)) continue;
    padTo4();
    const listBuf = Buffer.alloc(4 + p.params.length * 2);
    listBuf.writeUInt32LE(p.params.length, 0);
    for (let k = 0; k < p.params.length; k += 1) {
      listBuf.writeUInt16LE(tIdx(p.params[k]), 4 + k * 2);
    }
    protoParamOffs.set(key, pushBytes(listBuf));
    typeListCount += 1;
  }

  // 2. CODE_ITEM (4-byte aligned)
  padTo4();
  const codeItemOff = cursor;
  const handlerBytes = [];
  writeUleb128(handlerBytes, 1);    // encoded_catch_handler_list.size = 1
  writeSleb128(handlerBytes, 0);    // encoded_catch_handler.size = 0 (catch-all only)
  writeUleb128(handlerBytes, 0x1f); // catch_all_addr = 0x1f
  const insnsPadWords = insns.length % 2 === 1 ? 1 : 0;
  const codeSize = 16 + (insns.length + insnsPadWords) * 2 + 8 + handlerBytes.length;
  const codeBuf = Buffer.alloc(codeSize);
  codeBuf.writeUInt16LE(8, 0);            // registers_size
  codeBuf.writeUInt16LE(1, 2);            // ins_size
  codeBuf.writeUInt16LE(2, 4);            // outs_size
  codeBuf.writeUInt16LE(1, 6);            // tries_size
  codeBuf.writeUInt32LE(0, 8);            // debug_info_off
  codeBuf.writeUInt32LE(insns.length, 12); // insns_size
  for (let i = 0; i < insns.length; i += 1) {
    codeBuf.writeUInt16LE(insns[i], 16 + i * 2);
  }
  const triesOff = 16 + (insns.length + insnsPadWords) * 2;
  codeBuf.writeUInt32LE(0x09, triesOff);     // start_addr
  codeBuf.writeUInt16LE(0x15, triesOff + 4); // insn_count (0x09..0x1d inclusive)
  codeBuf.writeUInt16LE(1, triesOff + 6);    // handler_off (skip 1-byte list size)
  Buffer.from(handlerBytes).copy(codeBuf, triesOff + 8);
  pushBytes(codeBuf);

  // 3. STRING_DATA_ITEMs (unaligned)
  const stringDataStart = cursor;
  const stringDataOffs = [];
  for (const s of strings) {
    const utf8 = Buffer.from(s, 'utf8');
    const lenBytes = [];
    writeUleb128(lenBytes, s.length);
    const entry = Buffer.concat([Buffer.from(lenBytes), utf8, Buffer.from([0])]);
    stringDataOffs.push(pushBytes(entry));
  }

  // 4. CLASS_DATA_ITEM (unaligned)
  const classDataOff = cursor;
  const cdBytes = [];
  writeUleb128(cdBytes, 1); // static_fields_size
  writeUleb128(cdBytes, 0); // instance_fields_size
  writeUleb128(cdBytes, 1); // direct_methods_size
  writeUleb128(cdBytes, 0); // virtual_methods_size
  // static field: EvdevGrab.keep
  writeUleb128(cdBytes, fIdx('LEvdevGrab;', 'keep'));
  writeUleb128(cdBytes, 0x0009); // ACC_PUBLIC | ACC_STATIC
  // direct method: EvdevGrab.main
  writeUleb128(cdBytes, mIdx('LEvdevGrab;', 'main'));
  writeUleb128(cdBytes, 0x0009); // ACC_PUBLIC | ACC_STATIC
  writeUleb128(cdBytes, codeItemOff);
  pushBytes(Buffer.from(cdBytes));

  // 5. MAP_LIST (4-byte aligned)
  padTo4();
  const mapOff = cursor;
  const mapEntries = [
    [0x0000, 1, 0],
    [0x0001, strings.length, stringIdsOff],
    [0x0002, types.length, typeIdsOff],
    [0x0003, protoDefs.length, protoIdsOff],
    [0x0004, fieldDefs.length, fieldIdsOff],
    [0x0005, methodDefs.length, methodIdsOff],
    [0x0006, 1, classDefsOff],
    [0x1001, typeListCount, typeListStart],
    [0x2001, 1, codeItemOff],
    [0x2002, strings.length, stringDataStart],
    [0x2000, 1, classDataOff],
    [0x1000, 1, mapOff],
  ];
  const mapBuf = Buffer.alloc(4 + mapEntries.length * 12);
  mapBuf.writeUInt32LE(mapEntries.length, 0);
  for (let i = 0; i < mapEntries.length; i += 1) {
    const [type, size, off] = mapEntries[i];
    mapBuf.writeUInt16LE(type, 4 + i * 12);
    mapBuf.writeUInt16LE(0, 4 + i * 12 + 2);
    mapBuf.writeUInt32LE(size, 4 + i * 12 + 4);
    mapBuf.writeUInt32LE(off, 4 + i * 12 + 8);
  }
  pushBytes(mapBuf);

  const fileSize = cursor;
  const out = Buffer.alloc(fileSize);

  // Copy data section
  Buffer.concat(chunks).copy(out, dataOff);

  // Write string_ids
  for (let i = 0; i < strings.length; i += 1) {
    out.writeUInt32LE(stringDataOffs[i], stringIdsOff + i * 4);
  }
  // Write type_ids
  for (let i = 0; i < types.length; i += 1) {
    out.writeUInt32LE(sIdx(types[i]), typeIdsOff + i * 4);
  }
  // Write proto_ids
  for (let i = 0; i < protoDefs.length; i += 1) {
    const p = protoDefs[i];
    const pOff = protoIdsOff + i * 12;
    out.writeUInt32LE(sIdx(p.shorty), pOff);
    out.writeUInt32LE(tIdx(p.ret), pOff + 4);
    out.writeUInt32LE(p.params.length ? protoParamOffs.get(p.params.join(',')) : 0, pOff + 8);
  }
  // Write field_ids
  for (let i = 0; i < fieldDefs.length; i += 1) {
    const f = fieldDefs[i];
    const off = fieldIdsOff + i * 8;
    out.writeUInt16LE(tIdx(f.cls), off);
    out.writeUInt16LE(tIdx(f.type), off + 2);
    out.writeUInt32LE(sIdx(f.name), off + 4);
  }
  // Write method_ids
  for (let i = 0; i < methodDefs.length; i += 1) {
    const m = methodDefs[i];
    const off = methodIdsOff + i * 8;
    out.writeUInt16LE(tIdx(m.cls), off);
    out.writeUInt16LE(pIdx(m.ret, m.params), off + 2);
    out.writeUInt32LE(sIdx(m.name), off + 4);
  }
  // Write class_def (LEvdevGrab)
  out.writeUInt32LE(tIdx('LEvdevGrab;'), classDefsOff);          // class_idx
  out.writeUInt32LE(0x0001, classDefsOff + 4);                    // ACC_PUBLIC
  out.writeUInt32LE(tIdx('Ljava/lang/Object;'), classDefsOff + 8);// superclass_idx
  out.writeUInt32LE(0, classDefsOff + 12);                        // interfaces_off
  out.writeUInt32LE(0xffffffff, classDefsOff + 16);               // source_file_idx (NO_INDEX)
  out.writeUInt32LE(0, classDefsOff + 20);                        // annotations_off
  out.writeUInt32LE(classDataOff, classDefsOff + 24);             // class_data_off
  out.writeUInt32LE(0, classDefsOff + 28);                        // static_values_off

  // Write header
  Buffer.from('6465780a30333500', 'hex').copy(out, 0); // "dex\n035\0"
  out.writeUInt32LE(fileSize, 32);
  out.writeUInt32LE(HEADER_SIZE, 36);
  out.writeUInt32LE(0x12345678, 40);
  out.writeUInt32LE(0, 44); // link_size
  out.writeUInt32LE(0, 48); // link_off
  out.writeUInt32LE(mapOff, 52);
  out.writeUInt32LE(strings.length, 56);
  out.writeUInt32LE(stringIdsOff, 60);
  out.writeUInt32LE(types.length, 64);
  out.writeUInt32LE(typeIdsOff, 68);
  out.writeUInt32LE(protoDefs.length, 72);
  out.writeUInt32LE(protoIdsOff, 76);
  out.writeUInt32LE(fieldDefs.length, 80);
  out.writeUInt32LE(fieldIdsOff, 84);
  out.writeUInt32LE(methodDefs.length, 88);
  out.writeUInt32LE(methodIdsOff, 92);
  out.writeUInt32LE(1, 96);
  out.writeUInt32LE(classDefsOff, 100);
  out.writeUInt32LE(fileSize - dataOff, 104);
  out.writeUInt32LE(dataOff, 108);

  // SHA-1 signature over bytes [32..end]
  const sha1 = crypto.createHash('sha1').update(out.subarray(32)).digest();
  sha1.copy(out, 12);

  // Adler-32 checksum over bytes [12..end]
  out.writeUInt32LE(adler32(out, 12), 8);

  cachedEvdevGrabDex = out;
  return out;
}

/**
 * Build an Android mksh-compatible script that:
 * 1) watches `getevent -l` for physical `KEY_POWER DOWN`
 * 2) grabs internal touchscreen evdev nodes via `EvdevGrab` (`EVIOCGRAB`)
 * 3) cleanly exits on stdin line (`cleanup normal`), or auto-wakes display on EOF/signal (`cleanup eof`)
 * @param {{ eventPaths?: string[], dexPath?: string }} opts
 * @returns {string}
 */
function buildTouchGuardShellScript({ eventPaths = [], dexPath = TOUCH_GUARD_DEVICE_DEX_PATH } = {}) {
  const safePaths = Array.isArray(eventPaths)
    ? eventPaths.filter((p) => typeof p === 'string' && SAFE_EVENT_PATH_RE.test(p))
    : [];
  const safeDex = String(dexPath || TOUCH_GUARD_DEVICE_DEX_PATH).replace(/[^a-zA-Z0-9_./-]/g, '');

  const lines = [
    '_cleaned=0',
    'GPID=""',
    'cleanup() {',
    '  if [ "$_cleaned" -eq 1 ]; then return; fi',
    '  _cleaned=1',
    '  if [ -n "$GPID" ]; then kill "$GPID" 2>/dev/null; fi',
    '  if [ "$1" = "eof" ]; then',
    '    cmd display power-off 0 >/dev/null 2>&1',
    '    sleep 0.1',
    '    cmd display power-reset 0 >/dev/null 2>&1',
    '    input keyevent 224 >/dev/null 2>&1',
    '  fi',
    '}',
    "trap 'cleanup eof; exit 0' HUP INT TERM",
    'getevent -l 2>/dev/null &',
    'GPID=$!',
  ];

  if (safePaths.length > 0) {
    lines.push(`CLASSPATH="${safeDex}" app_process / EvdevGrab ${safePaths.join(' ')}`);
    lines.push('if [ $? -eq 0 ]; then cleanup normal; else cleanup eof; fi');
  } else {
    lines.push(`echo "${TOUCH_GUARD_READY_PREFIX}:0"`);
    lines.push('if read _cmd; then cleanup normal; else cleanup eof; fi');
  }

  return lines.join('\n');
}

function isPhysicalPowerKeyDownLine(line) {
  return /\bEV_KEY\b.*\bKEY_POWER\b.*\bDOWN\b/i.test(String(line || ''));
}

module.exports = {
  EVIOCGRAB,
  TOUCH_GUARD_DEVICE_DEX_PATH,
  TOUCH_GUARD_READY_PREFIX,
  parseTouchscreenEventPaths,
  buildEvdevGrabDex,
  buildTouchGuardShellScript,
  isPhysicalPowerKeyDownLine,
};
