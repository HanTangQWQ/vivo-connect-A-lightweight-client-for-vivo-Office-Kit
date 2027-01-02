'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { createZipBuffer } = require('./note-export');

function buildTarHeader(entryName, sizeBytes, mtimeMs = Date.now()) {
  const safeName = String(entryName || 'file.bin').replace(/^\/+/, '');
  const header = Buffer.alloc(512, 0);

  const writeStr = (offset, maxLen, str) => {
    const b = Buffer.from(String(str), 'utf8');
    b.copy(header, offset, 0, Math.min(b.length, maxLen));
  };
  const writeOctal = (offset, len, val) => {
    const s = Math.max(0, Number(val) || 0).toString(8).padStart(len - 1, '0');
    writeStr(offset, len - 1, s.slice(-(len - 1)));
    header[offset + len - 1] = 0;
  };

  writeStr(0, 100, safeName);
  writeOctal(100, 8, 0o644);
  writeOctal(108, 8, 0);
  writeOctal(116, 8, 0);
  const sizeNum = Math.max(0, Math.floor(Number(sizeBytes) || 0));
  if (sizeNum <= 0o77777777777) {
    writeOctal(124, 12, sizeNum);
  } else {
    header[124] = 0x80;
    let val = BigInt(sizeNum);
    for (let i = 0; i < 11; i += 1) {
      header[135 - i] = Number(val & 0xffn);
      val >>= 8n;
    }
  }
  writeOctal(136, 12, Math.floor((Number(mtimeMs) || Date.now()) / 1000));
  header.fill(0x20, 148, 156); // checksum field spaces before computing
  header[156] = 0x30; // '0' regular file
  writeStr(257, 6, 'ustar\0');
  writeStr(263, 2, '00');

  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  const chk = sum.toString(8).padStart(6, '0');
  writeStr(148, 6, chk);
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

/**
 * Build an uncompressed POSIX USTAR TAR archive containing one file.
 * Matches vivo pcsuite /upload/drop_file_to_phone?type=tar streaming upload format.
 * @param {string} fileName
 * @param {Buffer} contentBuf
 * @returns {Buffer}
 */
function createSingleFileTar(fileName, contentBuf) {
  const safeName = path.basename(String(fileName || 'file.bin'));
  const data = Buffer.isBuffer(contentBuf) ? contentBuf : Buffer.from(contentBuf || '');
  const header = buildTarHeader(safeName, data.length);
  const rem = data.length % 512;
  const padLen = rem === 0 ? 0 : 512 - rem;
  const pad = Buffer.alloc(padLen, 0);
  const eof = Buffer.alloc(1024, 0);
  return Buffer.concat([header, data, pad, eof]);
}

function guessAudioMimeType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.m4a' || ext === '.mp4') return 'audio/mp4';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.aac') return 'audio/aac';
  if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
  if (ext === '.flac') return 'audio/flac';
  if (ext === '.amr') return 'audio/amr';
  return 'application/octet-stream';
}

function guessInlineMimeType(filePath) {
  const rawPath = String(filePath || '').replace(/\\/g, '/');
  const ext = path.extname(rawPath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.heic' || ext === '.heif') return 'image/heic';
  if (ext === '.dng') return 'image/x-adobe-dng';
  if (ext === '.mp4' || ext === '.m4v') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mkv') return 'video/x-matroska';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.3gp') return 'video/3gpp';
  if (ext === '.avi') return 'video/x-msvideo';
  if (ext === '.m4a') return 'audio/mp4';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.aac') return 'audio/aac';
  if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
  if (ext === '.flac') return 'audio/flac';
  if (ext === '.amr') return 'audio/amr';
  return 'application/octet-stream';
}

function normalizeFileItems(payload) {
  if (!payload || typeof payload !== 'object') return [];
  const d = payload.data !== undefined ? payload.data : payload;
  if (Array.isArray(d)) return d;

  // Real device format: { dataList: [ ...fileObjs ] } or grouped { dataList: [{ time: "今天", dataList: { "相机 | 图片": [...] } }] }
  if (d && Array.isArray(d.dataList)) {
    const flat = [];
    for (const entry of d.dataList) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.isGroup === true) continue;
      if (entry.fileName !== undefined || entry.savePath !== undefined) {
        if (!entry.fileName && !entry.name && !entry.savePath && !entry.path) continue;
        flat.push(entry);
      } else if (entry.dataList && typeof entry.dataList === 'object') {
        if (Array.isArray(entry.dataList)) {
          flat.push(...entry.dataList);
        } else {
          for (const [groupName, groupItems] of Object.entries(entry.dataList)) {
            if (Array.isArray(groupItems)) {
              for (const item of groupItems) {
                if (item && typeof item === 'object') {
                  flat.push({
                    ...item,
                    _group: groupName,
                    _timeGroup: entry.time || '',
                  });
                }
              }
            }
          }
        }
      }
    }
    return flat;
  }

  if (d && Array.isArray(d.list)) return d.list;
  if (d && Array.isArray(d.fileList)) return d.fileList;
  if (d && Array.isArray(d.items)) return d.items;
  if (d && Array.isArray(d.groupList)) {
    const flat = [];
    for (const grp of d.groupList) {
      if (grp && Array.isArray(grp.list)) flat.push(...grp.list);
      else if (grp && Array.isArray(grp.items)) flat.push(...grp.items);
    }
    return flat;
  }
  return [];
}

function _cleanInnerRoot(innerRoot) {
  const cleaned = String(innerRoot || '/storage/emulated/0').trim().replace(/\/+$/, '');
  return cleaned || '/storage/emulated/0';
}

function normalizeListPath(dirPath, innerRoot = '/storage/emulated/0') {
  const root = _cleanInnerRoot(innerRoot);
  const raw = String(dirPath || '').trim();
  if (!raw || raw === '/') return '/';
  const cleaned = raw.replace(/\/+$/, '');
  if (!cleaned || cleaned === '/' || cleaned === root || root.startsWith(`${cleaned}/`)) {
    return '/';
  }
  if (cleaned.startsWith(`${root}/`) || cleaned.startsWith('/storage/')) {
    return cleaned;
  }
  if (cleaned.startsWith('/')) {
    return `${root}${cleaned}`;
  }
  return `${root}/${cleaned}`;
}

function resolvePcReceiveDir(customDir = '') {
  const explicit = String(customDir || '').trim();
  if (explicit) {
    return { saveDir: explicit, source: 'custom' };
  }
  try {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const pcsuiteCfgPath = path.join(appData, 'pcsuite', 'config.json');
    if (fs.existsSync(pcsuiteCfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(pcsuiteCfgPath, 'utf8'));
      const rp = cfg && typeof cfg.receiveFilesPath === 'string' ? cfg.receiveFilesPath.trim() : '';
      if (rp) {
        return { saveDir: rp, source: 'pcsuite-config' };
      }
    }
  } catch (_) {
    // fallback to default Downloads\vivo办公套件
  }
  const downloadsBase = path.join(os.homedir(), 'Downloads');
  return { saveDir: path.join(downloadsBase, 'vivo办公套件'), source: 'default' };
}

function sanitizeFileName(name) {
  const base = path.basename(String(name || 'file.bin').replace(/\\/g, '/'));
  let clean = base.replace(/[\r\n<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  if (!clean || clean === '.' || clean === '..') {
    return `file_${Date.now()}.bin`;
  }
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(clean)) {
    clean = `_${clean}`;
  }
  return clean;
}

function getUniqueSavePath(dir, rawFileName) {
  const safeName = sanitizeFileName(rawFileName);
  const parsed = path.parse(safeName);
  let candidate = path.join(dir, safeName);
  let idx = 1;
  while (fs.existsSync(candidate) && idx < 9999) {
    candidate = path.join(dir, `${parsed.name} (${idx})${parsed.ext}`);
    idx += 1;
  }
  return candidate;
}

function isValidTarHeader(blk) {
  if (!Buffer.isBuffer(blk) || blk.length < 512) return false;
  const magic = blk.toString('ascii', 257, 262);
  if (magic === 'ustar') return true;
  let stored = parseInt(blk.toString('ascii', 148, 156).replace(/\0.*$/, '').trim(), 8);
  if (Number.isNaN(stored)) return false;
  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += i >= 148 && i < 156 ? 32 : blk[i];
  }
  return sum === stored;
}

/**
 * Parse POSIX USTAR / PAX / GNU LongName TAR stream chunk-by-chunk directly into disk files.
 */
async function extractTarResponseStream(upstreamRes, { saveDir, fallbackFileName = '', totalBytesHint = 0, onChunk = () => {} }) {
  fs.mkdirSync(saveDir, { recursive: true });

  let buf = Buffer.alloc(0);
  let mode = 'check_first'; // 'check_first' | 'tar_header' | 'tar_data' | 'tar_pad' | 'tar_meta' | 'raw_stream'
  let entrySize = 0;
  let remaining = 0;
  let padRemaining = 0;
  let metaType = '';
  let metaChunks = [];
  let pendingLongName = '';
  let pendingPaxSize = null;
  let writeStream = null;
  let tempPath = '';
  let finalPath = '';
  let rawBytesWritten = 0;
  const savedFiles = [];

  const parsePaxFields = (text) => {
    const out = { path: '', size: null };
    for (const line of String(text || '').split('\n')) {
      const sp = line.indexOf(' ');
      if (sp > 0) {
        const kv = line.slice(sp + 1);
        if (kv.startsWith('path=')) out.path = kv.slice(5);
        else if (kv.startsWith('size=')) {
          const n = Number(kv.slice(5));
          if (Number.isFinite(n) && n >= 0) out.size = n;
        }
      }
    }
    return out;
  };

  const closeCurrentStream = async (commit = true) => {
    if (!writeStream) return;
    const ws = writeStream;
    const tp = tempPath;
    const fp = finalPath;
    writeStream = null;
    tempPath = '';
    finalPath = '';
    await new Promise((res, rej) => {
      ws.on('error', rej);
      ws.end(() => res());
    });
    if (commit && tp && fp) {
      if (fs.existsSync(fp)) {
        const alt = getUniqueSavePath(saveDir, path.basename(fp));
        fs.renameSync(tp, alt);
        savedFiles.push(alt);
      } else {
        fs.renameSync(tp, fp);
        savedFiles.push(fp);
      }
    } else if (tp && fs.existsSync(tp)) {
      fs.unlinkSync(tp);
    }
  };

  const startEntryWrite = (nameStr, sizeNum) => {
    const cleanTarget = getUniqueSavePath(saveDir, nameStr || fallbackFileName || 'vivo_file.bin');
    finalPath = cleanTarget;
    tempPath = path.join(saveDir, `.vivo_recv_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.download`);
    writeStream = fs.createWriteStream(tempPath);
    entrySize = sizeNum;
    remaining = sizeNum;
    padRemaining = (512 - (sizeNum % 512)) % 512;
  };

  const writeToStream = (chunk) =>
    new Promise((res, rej) => {
      if (!writeStream) return res();
      if (writeStream.write(chunk)) return res();
      const onDrain = () => {
        cleanup();
        res();
      };
      const onErr = (err) => {
        cleanup();
        rej(err);
      };
      const onClose = () => {
        cleanup();
        rej(new Error('写入流已提前关闭'));
      };
      const cleanup = () => {
        writeStream.removeListener('drain', onDrain);
        writeStream.removeListener('error', onErr);
        writeStream.removeListener('close', onClose);
      };
      writeStream.once('drain', onDrain);
      writeStream.once('error', onErr);
      writeStream.once('close', onClose);
    });

  try {
    for await (const chunk of upstreamRes) {
      if (mode === 'raw_stream') {
        await writeToStream(chunk);
        rawBytesWritten += chunk.length;
        onChunk({ fileName: path.basename(finalPath), receivedBytes: rawBytesWritten, totalBytes: totalBytesHint || rawBytesWritten });
        continue;
      }

      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;

      while (buf.length > 0) {
        if (mode === 'check_first') {
          if (buf.length < 512) break;
          if (isValidTarHeader(buf.subarray(0, 512))) {
            mode = 'tar_header';
          } else {
            mode = 'raw_stream';
            startEntryWrite(fallbackFileName || 'vivo_transfer.bin', totalBytesHint);
            await writeToStream(buf);
            rawBytesWritten += buf.length;
            onChunk({ fileName: path.basename(finalPath), receivedBytes: rawBytesWritten, totalBytes: totalBytesHint || rawBytesWritten });
            buf = Buffer.alloc(0);
            break;
          }
        }

        if (mode === 'tar_header') {
          if (buf.length < 512) break;
          const hdr = buf.subarray(0, 512);
          buf = buf.subarray(512);
          if (hdr.every((b) => b === 0)) {
            pendingLongName = '';
            continue;
          }
          const typeFlag = String.fromCharCode(hdr[156] || 0x30);
          const rawName = hdr.toString('utf8', 0, 100).replace(/\0.*$/, '');
          const prefix = hdr.toString('utf8', 345, 500).replace(/\0.*$/, '');
          let sizeVal = 0;
          if ((hdr[124] & 0x80) !== 0) {
            let v = 0n;
            for (let i = 125; i < 136; i += 1) {
              v = (v << 8n) | BigInt(hdr[i]);
            }
            sizeVal = Number(v);
          } else {
            const sizeOct = hdr.toString('ascii', 124, 136).replace(/\0.*$/, '').trim();
            if (sizeOct && !/^[0-7\s]+$/.test(sizeOct)) {
              throw new Error(`TAR 文件头大小字段非法: ${sizeOct}`);
            }
            sizeVal = sizeOct ? parseInt(sizeOct, 8) : 0;
          }
          if (pendingPaxSize !== null) {
            sizeVal = pendingPaxSize;
            pendingPaxSize = null;
          }
          if (!Number.isSafeInteger(sizeVal) || sizeVal < 0) {
            throw new Error(`TAR 文件大小超出有效范围: ${sizeVal}`);
          }

          if (typeFlag === 'L' || typeFlag === 'x' || typeFlag === 'g') {
            if (sizeVal > 64 * 1024) {
              throw new Error(`TAR 元数据块过大: ${sizeVal}`);
            }
            metaType = typeFlag;
            metaChunks = [];
            remaining = sizeVal;
            padRemaining = (512 - (sizeVal % 512)) % 512;
            mode = 'tar_meta';
            continue;
          }
          if (typeFlag === '5') {
            // Directory entry: ignore file write, skip any padding
            pendingLongName = '';
            if (sizeVal > 0) {
              remaining = sizeVal;
              padRemaining = (512 - (sizeVal % 512)) % 512;
              mode = 'tar_skip';
            }
            continue;
          }
          if (typeFlag !== '0' && typeFlag !== '7' && typeFlag !== '\0') {
            // Non-regular entry (symlink/hardlink/fifo/pax/etc.): skip data bytes without writing
            pendingLongName = '';
            if (sizeVal > 0 || padRemaining > 0) {
              remaining = sizeVal;
              padRemaining = (512 - (sizeVal % 512)) % 512;
              mode = 'tar_skip';
            }
            continue;
          }

          const resolvedName = pendingLongName || (prefix ? `${prefix}/${rawName}` : rawName);
          pendingLongName = '';
          startEntryWrite(resolvedName, sizeVal);
          if (sizeVal === 0) {
            await closeCurrentStream(true);
            mode = padRemaining > 0 ? 'tar_pad' : 'tar_header';
          } else {
            mode = 'tar_data';
          }
          continue;
        }

        if (mode === 'tar_meta') {
          const take = Math.min(remaining, buf.length);
          if (take > 0) {
            metaChunks.push(buf.subarray(0, take));
            buf = buf.subarray(take);
            remaining -= take;
          }
          if (remaining === 0) {
            const metaText = Buffer.concat(metaChunks).toString('utf8').replace(/\0+$/, '');
            if (metaType === 'L') pendingLongName = metaText;
            else if (metaType === 'x') {
              const pax = parsePaxFields(metaText);
              if (pax.path) pendingLongName = pax.path;
              if (pax.size !== null) pendingPaxSize = pax.size;
            }
            mode = padRemaining > 0 ? 'tar_pad' : 'tar_header';
          }
          continue;
        }

        if (mode === 'tar_data') {
          const take = Math.min(remaining, buf.length);
          if (take > 0) {
            const slice = buf.subarray(0, take);
            buf = buf.subarray(take);
            remaining -= take;
            rawBytesWritten += slice.length;
            await writeToStream(slice);
            onChunk({
              fileName: path.basename(finalPath),
              receivedBytes: rawBytesWritten,
              totalBytes: totalBytesHint || entrySize || rawBytesWritten,
            });
          }
          if (remaining === 0) {
            await closeCurrentStream(true);
            mode = padRemaining > 0 ? 'tar_pad' : 'tar_header';
          }
          continue;
        }

        if (mode === 'tar_skip') {
          const skip = Math.min(remaining, buf.length);
          buf = buf.subarray(skip);
          remaining -= skip;
          if (remaining === 0) {
            mode = padRemaining > 0 ? 'tar_pad' : 'tar_header';
          }
          continue;
        }

        if (mode === 'tar_pad') {
          const skip = Math.min(padRemaining, buf.length);
          buf = buf.subarray(skip);
          padRemaining -= skip;
          if (padRemaining === 0) {
            mode = 'tar_header';
          }
        }
      }
    }

    if (mode === 'check_first' && buf.length > 0) {
      startEntryWrite(fallbackFileName || 'vivo_transfer.bin', totalBytesHint);
      await writeToStream(buf);
      rawBytesWritten += buf.length;
      buf = Buffer.alloc(0);
    }
    await closeCurrentStream(true);
    return { savedFiles, totalBytes: rawBytesWritten };
  } catch (err) {
    await closeCurrentStream(false).catch(() => {});
    throw err;
  }
}

function resolvePhysicalDir(dirPath, innerRoot = '/storage/emulated/0') {
  const root = _cleanInnerRoot(innerRoot);
  const raw = String(dirPath || '').trim().replace(/\\/g, '/');
  if (!raw || raw === '/') return root;
  const cleaned = raw.replace(/\/+$/, '');
  if (!cleaned) return root;
  let candidate;
  if (cleaned === root || cleaned.startsWith(`${root}/`) || cleaned.startsWith('/storage/') || cleaned === '/sdcard' || cleaned.startsWith('/sdcard/')) {
    candidate = cleaned;
  } else if (cleaned.startsWith('/')) {
    candidate = `${root}${cleaned}`;
  } else {
    candidate = `${root}/${cleaned}`;
  }
  const normalized = path.posix.normalize(candidate).replace(/\/+$/, '') || '/';
  const inAllowedRoot =
    normalized === root ||
    normalized.startsWith(`${root}/`) ||
    normalized.startsWith('/storage/') ||
    normalized === '/sdcard' ||
    normalized.startsWith('/sdcard/');
  if (!inAllowedRoot || normalized === '/storage' || normalized === '/storage/emulated') {
    throw new Error(`出于安全保护，仅允许访问用户存储目录: ${dirPath}`);
  }
  return normalized;
}

/**
 * HTTP/HTTPS client for vivo pcsuite phone file management on port 10380.
 */
class FileManagerClient {
  static _canonicalMediaKey(item, innerRoot = '/storage/emulated/0') {
    const rawPath = String((item && (item.savePath || item.path || item.filePath)) || '').trim().replace(/\\/g, '/');
    if (rawPath) {
      const root = _cleanInnerRoot(innerRoot);
      const norm = rawPath.startsWith('/sdcard/')
        ? `${root}${rawPath.slice('/sdcard'.length)}`
        : (rawPath === '/sdcard' ? root : rawPath);
      return norm.toLowerCase();
    }
    return `${(item && (item.fileName || item.name)) || ''}|${(item && (item.fileSize || item.size)) || 0}|${(item && item.date) || 0}`;
  }

  _getInnerRoot(connector) {
    return _cleanInnerRoot(connector && connector.deviceInfo && connector.deviceInfo.innerRoot);
  }

  _ensureConnected(connector) {
    if (!connector || connector.status !== 'connected') {
      throw new Error('请先连接手机或平板');
    }
  }

  _isAdbMode(connector, adbManager, adbSerial) {
    return Boolean(connector && connector.mode === 'adb' && adbManager && (adbSerial || connector.serial));
  }

  _resolveAdbSerial(connector, adbSerial = '') {
    return String(adbSerial || (connector && connector.serial) || '').trim();
  }

  requestPermission(connector) {
    this._ensureConnected(connector);
    if (connector.mode === 'adb') {
      return Promise.resolve({ granted: true, source: 'adb' });
    }
    return new Promise((resolve) => {
      let settled = false;
      const onMsg = (text) => {
        if (!text || !text.startsWith('FILE_MANAGER:')) return;
        settled = true;
        clearTimeout(timer);
        connector.removeListener('ws-message', onMsg);
        resolve({ granted: true, raw: text });
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        connector.removeListener('ws-message', onMsg);
        resolve({ granted: true, timeout: true });
      }, 2000);
      connector.on('ws-message', onMsg);
      connector.sendWsMessage('FILE_MANAGER:');
    });
  }

  async listFiles(
    connector,
    {
      path: dirPath,
      type = 'REQUEST_POSTS_FILELIST',
      pageIndex = 0,
      pageNumber = 500,
      sortCondition,
      groupBy,
      adbManager = null,
      adbSerial = '',
      triggerMediaScan = false,
      fetchAll = false,
      maxPages,
    } = {}
  ) {
    this._ensureConnected(connector);
    const defaultConfigByType = {
      REQUEST_POSTS_ONE_MOTH_LIST: { data: '', sortCondition: 5, groupBy: 1 },
      REQUEST_POSTS_IMAGELIST: { data: '', sortCondition: 5, groupBy: 1 },
      REQUEST_POSTS_VIDEOLIST: { data: '', sortCondition: 5, groupBy: 0 },
      REQUEST_POSTS_AUDIOLIST: { data: '', sortCondition: 5, groupBy: 0 },
      REQUEST_POSTS_DOCSLIST: { data: '[PDF, DOC, XLS, PPT, TXT, VCF,IWORK,CAD, PSD, XMIND, 其他]', sortCondition: 5, groupBy: 0 },
      REQUEST_POSTS_FILELIST: { data: '/', sortCondition: 0, groupBy: 0 },
    };
    const preset = defaultConfigByType[type] || defaultConfigByType.REQUEST_POSTS_FILELIST;
    const isFileList = type === 'REQUEST_POSTS_FILELIST';
    const innerRoot = this._getInnerRoot(connector);
    const resolvedData = isFileList
      ? normalizeListPath(dirPath, innerRoot)
      : (dirPath !== undefined && dirPath !== '/' && dirPath !== '' ? dirPath : preset.data);

    let adbFallbackError = '';
    if (this._isAdbMode(connector, adbManager, adbSerial)) {
      const targetSerial = this._resolveAdbSerial(connector, adbSerial);
      if (isFileList) {
        const physicalDir = resolvePhysicalDir(resolvedData, innerRoot);
        if (triggerMediaScan && typeof adbManager.scanMediaPath === 'function') {
          adbManager.scanMediaPath(targetSerial, physicalDir).catch(() => {});
        }
        const adbItems = await adbManager.listDirectory(targetSerial, physicalDir);
        return {
          raw: { source: 'adb', physicalDir, totalCount: adbItems.length },
          items: adbItems,
          resolvedPath: resolvedData,
          innerRoot,
          listSource: 'adb',
        };
      }
      if (typeof adbManager.listCategoryFiles === 'function') {
        const catLimit = fetchAll ? 20000 : Math.max(50, Number(pageNumber) || 500);
        const catItems = await adbManager.listCategoryFiles(targetSerial, type, innerRoot, catLimit);
        const isAlbumCat = type === 'REQUEST_POSTS_IMAGELIST' || type === 'REQUEST_POSTS_VIDEOLIST';
        if (fetchAll && isAlbumCat && typeof adbManager.scanAlbumFilesystemDirs === 'function') {
          const seen = new Set(catItems.map((it) => FileManagerClient._canonicalMediaKey(it, innerRoot)));
          try {
            const fsItems = await adbManager.scanAlbumFilesystemDirs(targetSerial, type, innerRoot, 10000);
            for (const fi of fsItems) {
              const key = FileManagerClient._canonicalMediaKey(fi, innerRoot);
              if (seen.has(key)) continue;
              seen.add(key);
              catItems.push(fi);
            }
          } catch (err) {
            adbFallbackError = err && err.message ? err.message : String(err);
          }
        }
        return {
          raw: { source: 'adb', type, totalCount: catItems.length },
          items: catItems,
          resolvedPath: undefined,
          innerRoot,
          listSource: 'adb',
          ...(adbFallbackError ? { adbFallbackError } : {}),
        };
      }
    }

    if (isFileList && adbManager && adbSerial && typeof adbManager.listDirectory === 'function') {
      const physicalDir = resolvePhysicalDir(resolvedData, innerRoot);
      if (triggerMediaScan && typeof adbManager.scanMediaPath === 'function') {
        adbManager.scanMediaPath(adbSerial, physicalDir).catch(() => {});
      }
      try {
        const adbItems = await adbManager.listDirectory(adbSerial, physicalDir);
        return {
          raw: { source: 'adb', physicalDir, totalCount: adbItems.length },
          items: adbItems,
          resolvedPath: resolvedData,
          innerRoot,
          listSource: 'adb',
        };
      } catch (err) {
        adbFallbackError = err && err.message ? err.message : String(err);
      }
    }

    const perPage = Math.max(50, Number(pageNumber) || 500);
    const startPage = Number(pageIndex) || 0;
    const pageCap = Math.max(1, Math.min(80, Number(maxPages) || (fetchAll ? 60 : 4)));
    const allItems = [];
    const seenKeys = new Set();
    let firstRaw = null;
    let stoppedByDuplicatePage = false;

    for (let page = startPage; page < startPage + pageCap; page += 1) {
      const body = {
        category: '',
        data: resolvedData,
        fileCount: 0,
        sortCondition: sortCondition !== undefined ? Number(sortCondition) : preset.sortCondition,
        groupBy: groupBy !== undefined ? Number(groupBy) : preset.groupBy,
        type,
        pageIndex: page,
        pageNumber: perPage,
        versionTag: 1,
      };
      const res = await connector.probeEndpoint('/pc_file_manager/channel', 'POST', body, { timeout: 15000 });
      if (page === startPage) firstRaw = res.data;
      const batch = normalizeFileItems(res.data);
      if (page === startPage && batch.length === 0 && res.data && res.data.code !== undefined) {
        const codeStr = String(res.data.code).trim();
        if (!['0000', '0', '200'].includes(codeStr)) {
          throw new Error(res.data.msg || res.data.message || `文件列表请求失败 (${codeStr})`);
        }
      }
      let addedCount = 0;
      for (const item of batch) {
        const key = FileManagerClient._canonicalMediaKey(item, innerRoot);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        allItems.push(item);
        addedCount += 1;
      }
      if (page > startPage && addedCount === 0) {
        stoppedByDuplicatePage = true;
        break;
      }
      const rawTotal =
        res.data && res.data.data && res.data.data.totalCount !== undefined
          ? res.data.data.totalCount
          : res.data && res.data.totalCount;
      const totalCount = rawTotal !== undefined && rawTotal !== null && rawTotal !== '' ? Number(rawTotal) : NaN;
      // Note: vivo 10380 /pc_file_manager/channel sets totalCount = currentPageCount (e.g. 500) on full pages,
      // not the grand total. Only trust totalCount as a stop bound when it exceeds perPage.
      if (
        batch.length < perPage ||
        (Number.isFinite(totalCount) && totalCount > perPage && allItems.length >= totalCount) ||
        (!fetchAll && startPage !== 0)
      ) {
        break;
      }
    }

    if (
      fetchAll &&
      !isFileList &&
      adbManager &&
      adbSerial &&
      typeof adbManager.listCategoryFiles === 'function' &&
      (stoppedByDuplicatePage || allItems.length === 0)
    ) {
      try {
        const adbCat = await adbManager.listCategoryFiles(adbSerial, type, innerRoot, 20000);
        for (const item of adbCat) {
          const key = FileManagerClient._canonicalMediaKey(item, innerRoot);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          allItems.push(item);
        }
      } catch (err) {
        adbFallbackError = err && err.message ? err.message : String(err);
      }
    }

    if (
      fetchAll &&
      (type === 'REQUEST_POSTS_IMAGELIST' || type === 'REQUEST_POSTS_VIDEOLIST') &&
      adbManager &&
      adbSerial &&
      typeof adbManager.scanAlbumFilesystemDirs === 'function'
    ) {
      try {
        const fsItems = await adbManager.scanAlbumFilesystemDirs(adbSerial, type, innerRoot, 10000);
        for (const item of fsItems) {
          const key = FileManagerClient._canonicalMediaKey(item, innerRoot);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          allItems.push(item);
        }
      } catch (err) {
        adbFallbackError = err && err.message ? err.message : String(err);
      }
    }

    const result = {
      raw: firstRaw,
      items: allItems,
      resolvedPath: isFileList ? resolvedData : undefined,
      innerRoot,
      listSource: 'mediastore',
    };
    if (adbFallbackError) {
      result.adbFallbackError = adbFallbackError;
    }
    return result;
  }

  async searchFiles(connector, keyword, pageNumber = 100, { adbManager = null, adbSerial = '' } = {}) {
    this._ensureConnected(connector);
    if (this._isAdbMode(connector, adbManager, adbSerial) && typeof adbManager.searchFiles === 'function') {
      const items = await adbManager.searchFiles(this._resolveAdbSerial(connector, adbSerial), keyword, this._getInnerRoot(connector));
      return { raw: { source: 'adb', totalCount: items.length }, items };
    }
    const qs = `key=${encodeURIComponent(String(keyword || '').trim())}&type=0&pageNumber=${pageNumber}&pageIndex=0&sortCondition=5`;
    const res = await connector.probeEndpoint(`/pc_file_manager/global_search?${qs}`, 'GET', {}, { timeout: 15000 });
    return {
      raw: res.data,
      items: normalizeFileItems(res.data),
    };
  }

  async createDirectory(connector, dirPath, { adbManager = null, adbSerial = '' } = {}) {
    this._ensureConnected(connector);
    const targetPath = resolvePhysicalDir(dirPath, this._getInnerRoot(connector));
    if (this._isAdbMode(connector, adbManager, adbSerial) && typeof adbManager.mkdir === 'function') {
      return adbManager.mkdir(this._resolveAdbSerial(connector, adbSerial), targetPath);
    }
    const qs = `path=${encodeURIComponent(targetPath)}`;
    const res = await connector.probeEndpoint(`/pc_file_manager/create_directory?${qs}`, 'GET');
    return res.data;
  }

  async renameFile(connector, oldPath, newName, { adbManager = null, adbSerial = '' } = {}) {
    this._ensureConnected(connector);
    const safeOld = resolvePhysicalDir(oldPath, this._getInnerRoot(connector));
    const cleanNewName = path.posix.basename(String(newName || '').trim());
    if (!cleanNewName || cleanNewName === '.' || cleanNewName === '..') {
      throw new Error('请输入有效的新名称');
    }
    if (cleanNewName.startsWith('.')) {
      throw new Error('文件名不能以 "." 开头');
    }
    const newFullPath = path.posix.join(path.posix.dirname(safeOld), cleanNewName);
    if (this._isAdbMode(connector, adbManager, adbSerial) && typeof adbManager.renamePath === 'function') {
      const serial = this._resolveAdbSerial(connector, adbSerial);
      const res = await adbManager.renamePath(serial, safeOld, newFullPath);
      if (typeof adbManager.scanMediaPath === 'function') {
        adbManager.scanMediaPath(serial, path.posix.dirname(safeOld)).catch(() => {});
      }
      return res;
    }
    const res = await connector.probeEndpoint('/pc_file_manager/file_rename', 'POST', {
      srcPath: safeOld,
      newPath: newFullPath,
      newName: cleanNewName,
    });
    const d = res && res.data;
    const codeStr = d && d.code !== undefined && d.code !== null ? String(d.code).trim() : '';
    const isOkCode = !codeStr || ['0000', '0', '200'].includes(codeStr);
    const explicitlyFailed = !isOkCode || (d && d.data === false);
    if (explicitlyFailed) {
      if (codeStr === '0014') {
        throw new Error('修改失败：目标文件名已存在');
      }
      if (adbManager && adbSerial && typeof adbManager.renamePath === 'function') {
        try {
          const adbRes = await adbManager.renamePath(adbSerial, safeOld, newFullPath);
          if (typeof adbManager.scanMediaPath === 'function') {
            adbManager.scanMediaPath(adbSerial, path.posix.dirname(safeOld)).catch(() => {});
          }
          return adbRes;
        } catch (_) {
          // fall through to descriptive error from 10380
        }
      }
      if (codeStr === '0015') {
        throw new Error('修改失败：源文件不存在');
      }
      throw new Error((d && (d.msg || d.message)) || `修改失败${codeStr ? ` (${codeStr})` : ''}`);
    }
    return d;
  }

  async deleteFiles(connector, paths, { adbManager = null, adbSerial = '' } = {}) {
    this._ensureConnected(connector);
    const list = Array.isArray(paths) ? paths : [paths];
    const resolved = list.map((p) => resolvePhysicalDir(p, this._getInnerRoot(connector)));
    if (this._isAdbMode(connector, adbManager, adbSerial) && typeof adbManager.deletePaths === 'function') {
      const serial = this._resolveAdbSerial(connector, adbSerial);
      const res = await adbManager.deletePaths(serial, resolved);
      if (typeof adbManager.scanMediaPath === 'function' && resolved[0]) {
        adbManager.scanMediaPath(serial, path.posix.dirname(resolved[0])).catch(() => {});
      }
      return res;
    }
    const res = await connector.probeEndpoint('/pc_file_manager/delete_info', 'POST', {
      list: resolved,
      bucketId: [],
    });
    return res.data;
  }

  async streamDownload(connector, filePath, res, { inline = false, rangeHeader = '', adbManager = null, adbSerial = '' } = {}) {
    this._ensureConnected(connector);
    const safeRemotePath = resolvePhysicalDir(filePath, this._getInnerRoot(connector));
    if (this._isAdbMode(connector, adbManager, adbSerial)) {
      const serial = this._resolveAdbSerial(connector, adbSerial);
      const remotePath = safeRemotePath;
      const fileName = path.basename(String(remotePath || 'download.bin'));
      const stat = typeof adbManager.statPath === 'function'
        ? await adbManager.statPath(serial, remotePath)
        : { exists: true, isDirectory: false, size: 0 };
      if (!stat.exists || stat.isDirectory) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '文件不存在或为目录' }));
        return;
      }
      const total = stat.size || 0;
      const contentType = inline ? guessInlineMimeType(remotePath) : 'application/octet-stream';
      const disp = `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fileName)}`;
      const cacheHdr = inline ? { 'Cache-Control': 'private, max-age=120' } : {};

      if (rangeHeader && rangeHeader.startsWith('bytes=') && total > 0) {
        const spec = rangeHeader.slice(6).split(',')[0].trim();
        const parts = spec.split('-');
        let start;
        let end;
        if (parts[0] === '') {
          const suffixLen = Number(parts[1]);
          if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` });
            res.end();
            return;
          }
          start = Math.max(0, total - Math.floor(suffixLen));
          end = total - 1;
        } else {
          start = Number(parts[0]);
          end = parts[1] === '' ? total - 1 : Number(parts[1]);
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        end = Math.min(end, total - 1);
        const wantLen = end - start + 1;

        if (typeof adbManager.spawnFileRangeStream === 'function') {
          const fastOk = await new Promise((resolveFast) => {
            let child = null;
            let skipLeft = 0;
            let remaining = wantLen;
            let headerSent = false;
            let settled = false;
            const finish = (ok) => {
              if (settled) return;
              settled = true;
              resolveFast(ok);
            };
            const killChild = () => {
              try { if (child) child.kill(); } catch (_) {}
            };
            try {
              const rsInfo = adbManager.spawnFileRangeStream(serial, remotePath, start, wantLen);
              child = rsInfo.child;
              skipLeft = rsInfo.offsetInFirst;
            } catch (_) {
              finish(false);
              return;
            }
            const onClose = () => {
              killChild();
              finish(true);
            };
            res.on('close', onClose);
            child.stdout.on('data', (chunk) => {
              if (remaining <= 0) {
                killChild();
                return;
              }
              let buf = chunk;
              if (skipLeft > 0) {
                if (buf.length <= skipLeft) {
                  skipLeft -= buf.length;
                  return;
                }
                buf = buf.subarray(skipLeft);
                skipLeft = 0;
              }
              if (!buf.length) return;
              if (buf.length > remaining) buf = buf.subarray(0, remaining);
              if (!headerSent) {
                headerSent = true;
                res.writeHead(206, {
                  'Content-Type': contentType,
                  'Content-Disposition': disp,
                  'Accept-Ranges': 'bytes',
                  'Content-Range': `bytes ${start}-${end}/${total}`,
                  'Content-Length': wantLen,
                  ...cacheHdr,
                });
              }
              res.write(buf);
              remaining -= buf.length;
              if (remaining <= 0) {
                res.removeListener('close', onClose);
                res.end();
                killChild();
                finish(true);
              }
            });
            child.on('error', () => {
              res.removeListener('close', onClose);
              if (headerSent) {
                if (!res.writableEnded) res.end();
                finish(true);
              } else {
                finish(false);
              }
            });
            child.on('close', () => {
              res.removeListener('close', onClose);
              if (headerSent) {
                if (!res.writableEnded) res.end();
                finish(true);
              } else {
                finish(false);
              }
            });
          });
          if (fastOk) return;
        }

        if (typeof adbManager.pullPath === 'function') {
          const tmpFile = path.join(os.tmpdir(), `vivo-adb-dl-${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${sanitizeFileName(fileName)}`);
          try {
            await adbManager.pullPath(serial, remotePath, tmpFile, 120000);
            res.writeHead(206, {
              'Content-Type': contentType,
              'Content-Disposition': disp,
              'Accept-Ranges': 'bytes',
              'Content-Range': `bytes ${start}-${end}/${total}`,
              'Content-Length': wantLen,
              ...cacheHdr,
            });
            const rs = fs.createReadStream(tmpFile, { start, end });
            rs.on('close', () => fs.rmSync(tmpFile, { force: true }));
            rs.on('error', () => fs.rmSync(tmpFile, { force: true }));
            rs.pipe(res);
            return;
          } catch (err) {
            fs.rmSync(tmpFile, { force: true });
            if (!res.headersSent) {
              res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: false, error: err.message }));
            }
            return;
          }
        }
      }

      const headers = {
        'Content-Type': contentType,
        'Content-Disposition': disp,
        'Accept-Ranges': 'bytes',
        ...cacheHdr,
      };
      if (total > 0) headers['Content-Length'] = total;
      res.writeHead(200, headers);
      const child = adbManager.spawnFileReadStream(serial, remotePath);
      child.stdout.pipe(res);
      res.on('close', () => {
        if (!child.killed) {
          try { child.kill(); } catch (_) {}
        }
      });
      child.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      return;
    }
    const lib = connector.scheme === 'https' ? https : http;
    const targetPath = `/download/down_files?path=${encodeURIComponent(safeRemotePath)}&newToken=${encodeURIComponent(connector.token || '')}`;
    const headers = {
      newToken: connector.token || '',
      'X-ES-HTTP-VERSION': '1',
    };
    if (rangeHeader) {
      headers.Range = rangeHeader;
    }
    const reqOpts = {
      hostname: connector.ip,
      port: connector.port,
      path: targetPath,
      method: 'GET',
      headers,
      timeout: 60000,
    };
    if (connector.scheme === 'https') {
      reqOpts.rejectUnauthorized = false;
    }
    const proxyReq = lib.request(reqOpts, (upstreamRes) => {
      const fileName = path.basename(String(filePath || 'download.bin'));
      const upstreamCt = upstreamRes.headers['content-type'];
      const contentType =
        upstreamCt && upstreamCt !== 'application/octet-stream'
          ? upstreamCt
          : inline
            ? guessInlineMimeType(filePath)
            : 'application/octet-stream';
      const respHeaders = {
        'Content-Type': contentType,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      };
      if (inline) respHeaders['Cache-Control'] = 'private, max-age=120';
      if (upstreamRes.headers['content-length']) respHeaders['Content-Length'] = upstreamRes.headers['content-length'];
      if (upstreamRes.headers['content-range']) respHeaders['Content-Range'] = upstreamRes.headers['content-range'];
      if (upstreamRes.headers['accept-ranges']) respHeaders['Accept-Ranges'] = upstreamRes.headers['accept-ranges'];
      res.writeHead(upstreamRes.statusCode || 200, respHeaders);
      upstreamRes.pipe(res);
    });
    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      } else {
        res.end();
      }
    });
    proxyReq.end();
  }

  /**
   * Stream one or multiple files (local disk paths or in-memory buffers) as an uncompressed TAR archive
   * to the target device with real-time byte-level progress callbacks.
   */
  async uploadFilesWithProgress(
    connector,
    { files = [], targetDir = '/Download/vivo办公套件', taskId = '', onProgress = () => {}, adbManager = null, adbSerial = '' } = {}
  ) {
    this._ensureConnected(connector);
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('请选择要发送的文件');
    }

    const id = String(taskId || crypto.randomUUID().replace(/-/g, ''));
    const resolvedTargetDir = resolvePhysicalDir(targetDir, this._getInnerRoot(connector));

    if (this._isAdbMode(connector, adbManager, adbSerial) && typeof adbManager.pushFile === 'function') {
      const serial = this._resolveAdbSerial(connector, adbSerial);
      if (resolvedTargetDir !== this._getInnerRoot(connector) && typeof adbManager.mkdir === 'function') {
        await adbManager.mkdir(serial, resolvedTargetDir).catch(() => {});
      }
      const startedAt = Date.now();
      let totalRawBytes = 0;
      const preparedAdb = [];
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i] || {};
        const safeName = sanitizeFileName(f.fileName || (f.filePath ? path.basename(f.filePath) : `file-${i + 1}.bin`));
        let size = 0;
        if (f.filePath) {
          const st = await fs.promises.stat(f.filePath);
          if (!st.isFile()) throw new Error(`暂不支持直接发送文件夹: ${safeName}`);
          size = st.size;
        } else {
          const buf = Buffer.isBuffer(f.buffer) ? f.buffer : Buffer.from(f.buffer || '');
          size = buf.length;
        }
        totalRawBytes += size;
        preparedAdb.push({ index: i, fileName: safeName, filePath: f.filePath || '', buffer: f.buffer, size });
      }
      let sentBytes = 0;
      onProgress({
        id,
        phase: 'uploading',
        status: 'uploading',
        fileName: preparedAdb[0].fileName,
        fileCount: preparedAdb.length,
        currentIndex: 0,
        sentBytes: 0,
        totalBytes: totalRawBytes,
        percent: 0,
        speedBps: 0,
        targetDir: resolvedTargetDir,
      });
      for (const item of preparedAdb) {
        const remotePath = path.posix.join(resolvedTargetDir, item.fileName);
        let tempLocal = '';
        try {
          let localToPush = item.filePath;
          if (!localToPush) {
            tempLocal = path.join(os.tmpdir(), `vivo-adb-push-${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${item.fileName}`);
            fs.writeFileSync(tempLocal, Buffer.isBuffer(item.buffer) ? item.buffer : Buffer.from(item.buffer || ''));
            localToPush = tempLocal;
          }
          await adbManager.pushFile(serial, localToPush, remotePath);
        } finally {
          if (tempLocal) fs.rmSync(tempLocal, { force: true });
        }
        sentBytes += item.size;
        const pct = totalRawBytes > 0 ? Math.min(99, Math.round((sentBytes / totalRawBytes) * 100)) : 99;
        onProgress({
          id,
          phase: 'uploading',
          status: 'uploading',
          fileName: item.fileName,
          fileCount: preparedAdb.length,
          currentIndex: item.index,
          sentBytes,
          totalBytes: totalRawBytes,
          percent: pct,
          speedBps: Math.round((sentBytes * 1000) / Math.max(1, Date.now() - startedAt)),
          targetDir: resolvedTargetDir,
        });
      }
      if (typeof adbManager.scanMediaPath === 'function') {
        adbManager.scanMediaPath(serial, resolvedTargetDir).catch(() => {});
      }
      onProgress({
        id,
        phase: 'done',
        status: 'completed',
        fileName: preparedAdb.length === 1 ? preparedAdb[0].fileName : `${preparedAdb[0].fileName} 等 ${preparedAdb.length} 个文件`,
        fileCount: preparedAdb.length,
        currentIndex: preparedAdb.length - 1,
        sentBytes: totalRawBytes,
        totalBytes: totalRawBytes,
        percent: 100,
        speedBps: Math.round((totalRawBytes * 1000) / Math.max(1, Date.now() - startedAt)),
        targetDir: resolvedTargetDir,
      });
      return { statusCode: 200, data: { source: 'adb' }, targetDir: resolvedTargetDir, fileCount: preparedAdb.length, totalBytes: totalRawBytes };
    }

    const prepared = [];
    let totalRawBytes = 0;
    let totalTarBytes = 1024; // 2x512 EOF blocks

    for (let i = 0; i < files.length; i++) {
      const f = files[i] || {};
      const safeName = path.basename(String(f.fileName || (f.filePath ? path.basename(f.filePath) : `file-${i + 1}.bin`)));
      let size = 0;
      let buffer = null;
      let mtimeMs = Date.now();
      if (f.filePath) {
        const st = await fs.promises.stat(f.filePath);
        if (!st.isFile()) {
          throw new Error(`暂不支持直接发送文件夹: ${safeName}`);
        }
        size = st.size;
        mtimeMs = st.mtimeMs || Date.now();
      } else {
        buffer = Buffer.isBuffer(f.buffer) ? f.buffer : Buffer.from(f.buffer || '');
        size = buffer.length;
      }
      const rem = size % 512;
      const padLen = rem === 0 ? 0 : 512 - rem;
      totalRawBytes += size;
      totalTarBytes += 512 + size + padLen;
      prepared.push({
        index: i,
        fileName: safeName,
        filePath: f.filePath || '',
        buffer,
        size,
        padLen,
        mtimeMs,
      });
    }

    // Best-effort ensure destination directory exists on device (e.g. /storage/emulated/0/Download/vivo办公套件)
    if (resolvedTargetDir !== this._getInnerRoot(connector)) {
      await this.createDirectory(connector, resolvedTargetDir).catch(() => {});
    }

    const startedAt = Date.now();
    onProgress({
      id,
      phase: 'preparing',
      status: 'uploading',
      fileName: prepared[0].fileName,
      fileCount: prepared.length,
      currentIndex: 0,
      sentBytes: 0,
      totalBytes: totalRawBytes,
      percent: 0,
      speedBps: 0,
      targetDir: resolvedTargetDir,
    });

    await connector.probeEndpoint(`/pc_file_manager/drop_files_info?id=${id}`, 'POST', {
      id,
      dropFileItems: prepared.map((p, idx) => ({
        index: prepared.length === 1 ? -1 : idx,
        isDirectory: false,
        fileName: p.fileName,
        fileSize: p.size,
        savePath: resolvedTargetDir,
        date: Date.now(),
        fileType: 0,
        mimeType: '',
        ifDuplicated: 'rename',
      })),
      totalSize: totalRawBytes,
      totalCount: prepared.length,
      screen_w: 0,
      screen_h: 0,
      x: 0,
      y: 0,
      type: 'TO_PC_FILE_MANAGER',
      savePath: resolvedTargetDir,
    });

    const lib = connector.scheme === 'https' ? https : http;
    return new Promise((resolve, reject) => {
      const reqOpts = {
        hostname: connector.ip,
        port: connector.port,
        path: `/upload/drop_file_to_phone?id=${id}&type=tar`,
        method: 'POST',
        headers: {
          newToken: connector.token || '',
          'X-ES-HTTP-VERSION': '1',
          'Content-Type': 'application/octet-stream',
          'Content-Length': totalTarBytes,
        },
        timeout: 600000,
      };
      if (connector.scheme === 'https') {
        reqOpts.rejectUnauthorized = false;
      }

      let failed = false;
      const req = lib.request(reqOpts, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf8');
          let data = rawText;
          try {
            data = rawText ? JSON.parse(rawText) : {};
          } catch (_) {
            // keep raw text
          }
          onProgress({
            id,
            phase: 'done',
            status: 'completed',
            fileName: prepared.length === 1 ? prepared[0].fileName : `${prepared[0].fileName} 等 ${prepared.length} 个文件`,
            fileCount: prepared.length,
            currentIndex: prepared.length - 1,
            sentBytes: totalRawBytes,
            totalBytes: totalRawBytes,
            percent: 100,
            speedBps: Math.round((totalRawBytes * 1000) / Math.max(1, Date.now() - startedAt)),
            targetDir: resolvedTargetDir,
          });
          resolve({ statusCode: res.statusCode, data, targetDir: resolvedTargetDir, fileCount: prepared.length, totalBytes: totalRawBytes });
        });
      });

      const failReq = (err) => {
        if (failed) return;
        failed = true;
        onProgress({
          id,
          phase: 'error',
          status: 'error',
          fileName: prepared[0].fileName,
          fileCount: prepared.length,
          sentBytes: 0,
          totalBytes: totalRawBytes,
          percent: 0,
          targetDir: resolvedTargetDir,
          error: err.message,
        });
        reject(err);
      };

      req.on('timeout', () => {
        req.destroy(new Error('文件上传超时'));
      });
      req.on('error', failReq);

      const writeChunk = (buf) =>
        new Promise((resWrite, rejWrite) => {
          if (failed) {
            rejWrite(new Error('Upload aborted'));
            return;
          }
          const ok = req.write(buf);
          if (ok) resWrite();
          else req.once('drain', resWrite);
        });

      (async () => {
        let sentRaw = 0;
        let lastEmitAt = 0;
        const emitProgress = (file, force = false) => {
          const now = Date.now();
          if (!force && now - lastEmitAt < 80) return;
          lastEmitAt = now;
          const elapsedMs = Math.max(1, now - startedAt);
          const percent = totalRawBytes > 0 ? Math.min(99, Math.round((sentRaw / totalRawBytes) * 100)) : 99;
          onProgress({
            id,
            phase: 'uploading',
            status: 'uploading',
            fileName: file.fileName,
            fileCount: prepared.length,
            currentIndex: file.index,
            sentBytes: sentRaw,
            totalBytes: totalRawBytes,
            percent,
            speedBps: Math.round((sentRaw * 1000) / elapsedMs),
            targetDir: resolvedTargetDir,
          });
        };

        try {
          for (const item of prepared) {
            await writeChunk(buildTarHeader(item.fileName, item.size, item.mtimeMs));
            if (item.filePath) {
              const stream = fs.createReadStream(item.filePath, { highWaterMark: 65536 });
              for await (const chunk of stream) {
                await writeChunk(chunk);
                sentRaw += chunk.length;
                emitProgress(item);
              }
            } else if (item.buffer && item.buffer.length > 0) {
              const step = 65536;
              for (let off = 0; off < item.buffer.length; off += step) {
                const slice = item.buffer.subarray(off, Math.min(item.buffer.length, off + step));
                await writeChunk(slice);
                sentRaw += slice.length;
                emitProgress(item);
              }
            }
            if (item.padLen > 0) {
              await writeChunk(Buffer.alloc(item.padLen, 0));
            }
            emitProgress(item, true);
          }
          await writeChunk(Buffer.alloc(1024, 0));
          req.end();
        } catch (err) {
          if (!req.destroyed) req.destroy(err);
          failReq(err);
        }
      })();
    });
  }

  async uploadFile(connector, { fileName, buffer, targetDir = '/' }) {
    return this.uploadFilesWithProgress(connector, {
      files: [{ fileName, buffer }],
      targetDir,
    });
  }

  /**
   * Receive files pushed from phone (`FILE_TRANS_TAG`) via /pc_file_manager/download_info
   * + streaming /pc_file_manager/download TAR/file extraction into PC saveDir.
   */
  async receiveFilesFromPhone(
    connector,
    items = [],
    { saveDir = '', taskId = '', sourceType = 'FROM_PC_FILE_MANAGER', onProgress = () => {} } = {}
  ) {
    this._ensureConnected(connector);
    const list = (Array.isArray(items) ? items : [items]).filter(Boolean);
    if (!list.length) {
      throw new Error('手机端未提供有效的文件传输列表');
    }

    const id = String(taskId || crypto.randomUUID().replace(/-/g, ''));
    const resolved = saveDir ? { saveDir, source: 'explicit' } : resolvePcReceiveDir();
    const targetSaveDir = resolved.saveDir;
    fs.mkdirSync(targetSaveDir, { recursive: true });

    const downloadList = list.map((x) => x.path || x.filePath || x.savePath || '').filter(Boolean);
    if (!downloadList.length) {
      throw new Error('缺少手机端文件路径');
    }
    const totalBytes = list.reduce((sum, x) => sum + (Number(x.fileSize || x.size) || 0), 0);
    const firstFileName = list[0].fileName || path.basename(downloadList[0]);
    const displayFileName = list.length === 1 ? firstFileName : `${firstFileName} 等 ${list.length} 个文件`;

    const startedAt = Date.now();
    onProgress({
      id,
      direction: 'receive',
      phase: 'preparing',
      status: 'downloading',
      fileName: displayFileName,
      fileCount: list.length,
      sentBytes: 0,
      totalBytes,
      percent: 0,
      speedBps: 0,
      targetDir: targetSaveDir,
    });

    try {
      await connector.probeEndpoint(`/pc_file_manager/download_info?id=${id}`, 'POST', {
        downloadList,
        type: sourceType,
        total: totalBytes,
      });

      const lib = connector.scheme === 'https' ? https : http;
      const reqOpts = {
        hostname: connector.ip,
        port: connector.port,
        path: `/pc_file_manager/download?id=${id}`,
        method: 'GET',
        headers: {
          newToken: connector.token || '',
          'X-ES-HTTP-VERSION': '1',
        },
        timeout: 600000,
      };
      if (connector.scheme === 'https') {
        reqOpts.rejectUnauthorized = false;
      }

      const result = await new Promise((resolve, reject) => {
        const req = lib.request(reqOpts, (upstreamRes) => {
          if (upstreamRes.statusCode >= 400) {
            upstreamRes.resume();
            reject(new Error(`手机端拒绝传输或文件不存在 (HTTP ${upstreamRes.statusCode})`));
            return;
          }
          const hdrLen = Number(upstreamRes.headers['content-length']) || 0;
          const denom = totalBytes || hdrLen;
          let lastEmit = 0;

          extractTarResponseStream(upstreamRes, {
            saveDir: targetSaveDir,
            fallbackFileName: firstFileName,
            totalBytesHint: denom,
            onChunk: ({ fileName: curName, receivedBytes }) => {
              const now = Date.now();
              if (now - lastEmit < 100) return;
              lastEmit = now;
              const elapsedMs = Math.max(1, now - startedAt);
              const pct = denom > 0 ? Math.min(99, Math.round((receivedBytes / denom) * 100)) : 50;
              onProgress({
                id,
                direction: 'receive',
                phase: 'downloading',
                status: 'downloading',
                fileName: list.length === 1 ? (curName || firstFileName) : displayFileName,
                fileCount: list.length,
                sentBytes: receivedBytes,
                totalBytes: denom || receivedBytes,
                percent: pct,
                speedBps: Math.round((receivedBytes * 1000) / elapsedMs),
                targetDir: targetSaveDir,
              });
            },
          })
            .then(resolve)
            .catch(reject);
        });
        req.on('timeout', () => req.destroy(new Error('接收手机文件超时')));
        req.on('error', reject);
        req.end();
      });

      const finalBytes = Math.max(totalBytes, result.totalBytes || 0);
      const okCount = (result.savedFiles && result.savedFiles.length) || list.length;
      if (typeof connector.sendWsMessage === 'function') {
        try {
          connector.sendWsMessage(`TRANS_FILE_SUCCESS:${JSON.stringify({ successCount: okCount, id })}`);
        } catch (_) {
          // ignore WS close race after HTTP stream completion
        }
      }
      onProgress({
        id,
        direction: 'receive',
        phase: 'done',
        status: 'completed',
        fileName: displayFileName,
        fileCount: list.length,
        sentBytes: finalBytes,
        totalBytes: finalBytes,
        percent: 100,
        speedBps: Math.round((finalBytes * 1000) / Math.max(1, Date.now() - startedAt)),
        targetDir: targetSaveDir,
        savedPaths: result.savedFiles,
      });

      return {
        id,
        saveDir: targetSaveDir,
        savedPaths: result.savedFiles,
        totalBytes: finalBytes,
      };
    } catch (err) {
      if (typeof connector.sendWsMessage === 'function') {
        try {
          connector.sendWsMessage(`TRANS_FILE_FAIL:${JSON.stringify({ failCount: list.length, successCount: 0, failCode: 0, id })}`);
        } catch (_) {}
      }
      onProgress({
        id,
        direction: 'receive',
        phase: 'error',
        status: 'error',
        fileName: displayFileName,
        fileCount: list.length,
        sentBytes: 0,
        totalBytes,
        percent: 0,
        targetDir: targetSaveDir,
        error: err.message,
      });
      throw err;
    }
  }

  async _fetchSingleFileBuffer10380(connector, filePath, { maxBytes = 0, timeoutMs = 120000 } = {}) {
    const safeRemotePath = resolvePhysicalDir(filePath, this._getInnerRoot(connector));
    const lib = connector.scheme === 'https' ? https : http;
    const targetPath = `/download/down_files?path=${encodeURIComponent(safeRemotePath)}&newToken=${encodeURIComponent(connector.token || '')}`;
    const reqOpts = {
      hostname: connector.ip,
      port: connector.port,
      path: targetPath,
      method: 'GET',
      headers: {
        newToken: connector.token || '',
        'X-ES-HTTP-VERSION': '1',
      },
      ...(timeoutMs > 0 ? { timeout: timeoutMs } : {}),
    };
    if (connector.scheme === 'https') reqOpts.rejectUnauthorized = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const req = lib.request(reqOpts, (upstreamRes) => {
        if (upstreamRes.statusCode >= 400) {
          upstreamRes.resume();
          fail(new Error(`下载失败 (HTTP ${upstreamRes.statusCode}): ${filePath}`));
          return;
        }
        const chunks = [];
        let total = 0;
        upstreamRes.on('data', (c) => {
          total += c.length;
          if (maxBytes > 0 && total > maxBytes) {
            req.destroy();
            fail(new Error(`文件过大，超过上限 (${Math.round(maxBytes / 1024 / 1024)}MB)`));
            return;
          }
          chunks.push(c);
        });
        upstreamRes.on('end', () => {
          if (settled) return;
          settled = true;
          resolve(Buffer.concat(chunks));
        });
        upstreamRes.on('error', fail);
      });
      req.on('timeout', () => {
        req.destroy();
        fail(new Error(`下载超时: ${filePath}`));
      });
      req.on('error', fail);
      req.end();
    });
  }

  async fetchImageBuffer(connector, filePath, { adbManager = null, adbSerial = '', maxBytes = 25 * 1024 * 1024, timeoutMs = 15000 } = {}) {
    this._ensureConnected(connector);
    const remotePath = resolvePhysicalDir(filePath, this._getInnerRoot(connector));
    if (this._isAdbMode(connector, adbManager, adbSerial)) {
      const serial = this._resolveAdbSerial(connector, adbSerial);
      const stat = typeof adbManager.statPath === 'function'
        ? await adbManager.statPath(serial, remotePath)
        : { exists: true, isDirectory: false, size: 0 };
      if (!stat.exists || stat.isDirectory) {
        throw new Error('图片不存在或为目录');
      }
      if (maxBytes > 0 && stat.size > maxBytes) {
        throw new Error(`图片超过缩略图大小上限 (${Math.round(maxBytes / 1024 / 1024)}MB)`);
      }
      return new Promise((resolve, reject) => {
        const child = adbManager.spawnFileReadStream(serial, remotePath);
        const chunks = [];
        let total = 0;
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { child.kill(); } catch (_) {}
          reject(new Error(`读取图片超时: ${remotePath}`));
        }, timeoutMs);
        child.stdout.on('data', (c) => {
          total += c.length;
          if (maxBytes > 0 && total > maxBytes) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              try { child.kill(); } catch (_) {}
              reject(new Error('图片超过缩略图大小上限'));
            }
            return;
          }
          chunks.push(c);
        });
        child.on('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        });
        child.on('close', (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (code !== 0 && total === 0) {
            reject(new Error(`读取图片失败 (exit ${code})`));
            return;
          }
          resolve(Buffer.concat(chunks));
        });
      });
    }
    return this._fetchSingleFileBuffer10380(connector, remotePath, { maxBytes, timeoutMs });
  }

  async streamDownloadToFile(
    connector,
    filePath,
    localDestPath,
    { adbManager = null, adbSerial = '', maxBytes = 0, timeoutMs = 0 } = {}
  ) {
    this._ensureConnected(connector);
    const remotePath = resolvePhysicalDir(filePath, this._getInnerRoot(connector));
    fs.mkdirSync(path.dirname(localDestPath), { recursive: true });
    const tmpPart = `${localDestPath}.${crypto.randomBytes(4).toString('hex')}.part`;
    if (this._isAdbMode(connector, adbManager, adbSerial) && typeof adbManager.pullPath === 'function') {
      const serial = this._resolveAdbSerial(connector, adbSerial);
      if (typeof adbManager.statPath === 'function') {
        const stat = await adbManager.statPath(serial, remotePath);
        if (!stat.exists) throw new Error(`文件不存在: ${remotePath}`);
        if (!stat.isDirectory && maxBytes > 0 && stat.size > maxBytes) {
          throw new Error(`文件超过拖出上限 (${Math.round(maxBytes / 1024 / 1024)}MB)`);
        }
      }
      try {
        await adbManager.pullPath(serial, remotePath, tmpPart, timeoutMs);
        fs.renameSync(tmpPart, localDestPath);
        return localDestPath;
      } catch (err) {
        try { fs.rmSync(tmpPart, { recursive: true, force: true }); } catch (_) {}
        throw err;
      }
    }

    const lib = connector.scheme === 'https' ? https : http;
    const targetPath = `/download/down_files?path=${encodeURIComponent(remotePath)}&newToken=${encodeURIComponent(connector.token || '')}`;
    const reqOpts = {
      hostname: connector.ip,
      port: connector.port,
      path: targetPath,
      method: 'GET',
      headers: {
        newToken: connector.token || '',
        'X-ES-HTTP-VERSION': '1',
      },
      ...(timeoutMs > 0 ? { timeout: timeoutMs } : {}),
    };
    if (connector.scheme === 'https') reqOpts.rejectUnauthorized = false;

    return new Promise((resolve, reject) => {
      let settled = false;
      let ws = null;
      const cleanupFail = (err) => {
        if (settled) return;
        settled = true;
        if (ws) {
          try { ws.destroy(); } catch (_) {}
        }
        try { fs.rmSync(tmpPart, { force: true }); } catch (_) {}
        reject(err);
      };
      const req = lib.request(reqOpts, (upstreamRes) => {
        if (upstreamRes.statusCode >= 400) {
          upstreamRes.resume();
          cleanupFail(new Error(`下载失败 (HTTP ${upstreamRes.statusCode}): ${remotePath}`));
          return;
        }
        ws = fs.createWriteStream(tmpPart);
        let total = 0;
        upstreamRes.on('data', (c) => {
          total += c.length;
          if (maxBytes > 0 && total > maxBytes) {
            req.destroy();
            cleanupFail(new Error(`文件超过拖出上限 (${Math.round(maxBytes / 1024 / 1024)}MB)`));
          }
        });
        upstreamRes.on('error', cleanupFail);
        ws.on('error', cleanupFail);
        ws.on('finish', () => {
          if (settled) return;
          try {
            fs.renameSync(tmpPart, localDestPath);
            settled = true;
            resolve(localDestPath);
          } catch (err) {
            cleanupFail(err);
          }
        });
        upstreamRes.pipe(ws);
      });
      req.on('timeout', () => {
        req.destroy();
        cleanupFail(new Error(`下载超时: ${remotePath}`));
      });
      req.on('error', cleanupFail);
      req.end();
    });
  }

  _collectLocalDirZipEntries(rootDir, zipPrefix, entriesOut) {
    const list = fs.readdirSync(rootDir, { withFileTypes: true });
    for (const ent of list) {
      const full = path.join(rootDir, ent.name);
      const rel = zipPrefix ? `${zipPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        this._collectLocalDirZipEntries(full, rel, entriesOut);
      } else if (ent.isFile()) {
        entriesOut.push({ name: rel, data: fs.readFileSync(full) });
      }
    }
  }

  async downloadBatchAsZip(connector, paths = [], { adbManager = null, adbSerial = '' } = {}) {
    this._ensureConnected(connector);
    const list = (Array.isArray(paths) ? paths : [paths]).map((p) => String(p || '').trim()).filter(Boolean);
    if (!list.length) {
      throw new Error('请选择要下载的文件或文件夹');
    }

    const zipEntries = [];
    const usedNames = new Set();
    const makeUnique = (rawName) => {
      const clean = String(rawName || 'file.bin').replace(/^\/+/, '');
      let candidate = clean;
      let idx = 2;
      while (usedNames.has(candidate.toLowerCase())) {
        const ext = path.posix.extname(clean);
        const stem = ext ? clean.slice(0, -ext.length) : clean;
        candidate = `${stem} (${idx})${ext}`;
        idx += 1;
      }
      usedNames.add(candidate.toLowerCase());
      return candidate;
    };

    if (this._isAdbMode(connector, adbManager, adbSerial) && typeof adbManager.pullPath === 'function') {
      const serial = this._resolveAdbSerial(connector, adbSerial);
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-adb-zip-'));
      try {
        for (let i = 0; i < list.length; i += 1) {
          const rawPath = list[i];
          const remotePath = resolvePhysicalDir(rawPath, this._getInnerRoot(connector));
          const baseName = sanitizeFileName(path.posix.basename(remotePath));
          const itemDir = path.join(tmpRoot, String(i));
          fs.mkdirSync(itemDir, { recursive: true });
          const localTarget = path.join(itemDir, baseName);
          await adbManager.pullPath(serial, remotePath, localTarget);
          const st = fs.statSync(localTarget);
          if (st.isDirectory()) {
            const subEntries = [];
            this._collectLocalDirZipEntries(localTarget, baseName, subEntries);
            for (const ent of subEntries) {
              zipEntries.push({ name: makeUnique(ent.name), data: ent.data });
            }
          } else {
            zipEntries.push({ name: makeUnique(baseName), data: fs.readFileSync(localTarget) });
          }
        }
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
      return createZipBuffer(zipEntries);
    }

    for (const rawPath of list) {
      const remotePath = resolvePhysicalDir(rawPath, this._getInnerRoot(connector));
      const baseName = sanitizeFileName(path.posix.basename(remotePath));
      const buf = await this._fetchSingleFileBuffer10380(connector, remotePath);
      zipEntries.push({ name: makeUnique(baseName), data: buf });
    }
    return createZipBuffer(zipEntries);
  }
}

module.exports = {
  FileManagerClient,
  buildTarHeader,
  createSingleFileTar,
  extractTarResponseStream,
  resolvePcReceiveDir,
  sanitizeFileName,
  getUniqueSavePath,
  normalizeFileItems,
  normalizeListPath,
  resolvePhysicalDir,
  guessAudioMimeType,
  guessInlineMimeType,
};
