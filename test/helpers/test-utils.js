'use strict';

const assert = require('assert');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const {
  AdbManager,
  formatBrandLabel,
  isVivoFamilyBrand,
  resolveMarketName,
  isPadModelHint,
  inferAdbDeviceType,
  parseWmSizeOutput,
  parseWmDensityOutput,
  parseDfStorageOutput,
  parseWlanIpOutput,
  parseAdbMdnsServices,
} = require('../../src/adb-manager');
const { SavedDevicesStore } = require('../../src/device-history');
const {
  APP_FUNCTION_PKG,
  MEDIA_CONTROL_PREFIX,
  resolveNextLoopModeAfterSwitch,
  resolveAppDisplayName,
  buildTrackKey,
  parseAppFunctionOutput,
  parsePlaybackStateData,
  parseDeviceLyricsPayload,
  parseLrcLyrics,
  mergeLrcWithTranslation,
  parseDumpsysMediaSession,
  pickBestApkIconEntry,
  AdbMusicMonitor,
} = require('../../src/adb-music');
const { analyzePcmSpectrum, AdbMusicVisualizer } = require('../../src/adb-music-visualizer');
const { parseSsdpPacket, getActiveLanInterfaces } = require('../../src/ssdp-scanner');
const { VivoEsBridge, encodeEsFrame, decodeEsFrame, decodeStepTrace, isCloudEventUuid, ES_ERROR_MAP } = require('../../src/vivoes-bridge');
const { VivoEsAuthServer } = require('../../src/vivoes-auth');
const { PcsuiteCallbackServer } = require('../../src/callback-server');
const { VivoConnector, resolveOfficialPcDeviceId, generateToken } = require('../../src/vivo-connector');
const { DEVICE_TYPES, DIALOG_TYPES } = require('../../src/keymouse-manager');
const { VivoAccountManager } = require('../../src/vivo-account');
const { QrConnectManager, rsaEncryptPid, maskHostName, parseCandidateIps } = require('../../src/qr-connect');
const { VivoEsServiceManager } = require('../../src/service-manager');
const { ScreenMirrorManager } = require('../../src/screen-mirror');
const {
  WebMirrorManager,
  MAX_WEB10381_MIRROR_FPS,
  extractAnnexBPayload,
  extractMirrorAdtsPayload,
  extractH264Nalus,
  buildAvcCodecString,
  buildWsServerFrame,
  parseWsClientFrames,
} = require('../../src/web-mirror');
const { ExtScreenManager } = require('../../src/ext-screen');
const {
  FileManagerClient,
  createSingleFileTar,
  extractTarResponseStream,
  resolvePcReceiveDir,
  normalizeFileItems,
  normalizeListPath,
  resolvePhysicalDir,
} = require('../../src/file-manager');
const { AnnexBStreamSplitter, computeAlignedSize, parseAdbDisplaySize, AdbMirrorSession, isDisplayPowerOffSupportedOutput } = require('../../src/adb-mirror');
const {
  computeEffectiveScrcpyBitRate,
  buildScrcpyHighFpsCodecOptions,
  encodeScrcpyKeycode,
  encodeScrcpyText,
  encodeScrcpyTouch,
  encodeScrcpyScroll,
  encodeScrcpySetDisplayPower,
  encodeScrcpyStartApp,
  parseScrcpyAppList,
  parseAdbForegroundPackage,
  parseScrcpyNewDisplayIdFromLog,
  parseScrcpyVirtualDisplayId,
  hasActiveTaskOnDisplay,
  hasVisibleWindowOnDisplay,
  classifyScrcpyError,
  ScrcpyVideoParser,
  ScrcpyAudioParser,
  ScrcpyMirrorSession,
} = require('../../src/scrcpy-mirror');
const {
  parseTouchscreenEventPaths,
  buildEvdevGrabDex,
  buildTouchGuardShellScript,
  isPhysicalPowerKeyDownLine,
} = require('../../src/adb-evdev-grab');
const { ClipboardSyncManager, parseIncomingClipboardPayload } = require('../../src/clipboard-sync');
const { TaskRelayManager, HANDOFF_PC_ACTION, TELECOM_EVENT, CALL_STATE, buildPcConfigPayload, extractAdtsPayload, isLikelyImageBuffer } = require('../../src/task-relay');
const { DeviceRegistry } = require('../../src/device-registry');
const { VivoNotesManager, NoteMaodunCipher, extractNotePlainText, parseZipEntries, compareNotesForDisplay, NOTE_ACTION_CODE, NOTE_WS_CODE } = require('../../src/vivo-notes');
const {
  sanitizeExportFileName,
  createZipBuffer,
  readImageDimensions,
  vnoteHtmlToMarkdown,
  markdownToVnoteHtml,
  vnoteHtmlToPlainText,
  buildNoteDocxBuffer,
  buildNoteMarkdownZipBuffer,
} = require('../../src/note-export');
const { CameraShareManager, VCAM_FRIENDLY_NAME } = require('../../src/camera-share');
const { PcModeManager, PC_MODE_HASH_ID, mapPcModeAuthError } = require('../../src/pc-mode');
const {
  VivoCalendarManager,
  buildCalendarContentHash,
  resolveCalendarColorHex,
  formatCalendarDisplayName,
} = require('../../src/vivo-calendar');
const { VivoRecorderManager, classifyRecordCategory } = require('../../src/vivo-recorder');
const { SimpleWebSocket } = require('../../src/ws-client');
const { createAppServer, listenWithRetry } = require('../../src/server');

function sendWsTextFrame(socket, text) {
  const payload = Buffer.from(text, 'utf8');
  const header = payload.length < 126
    ? Buffer.from([0x81, payload.length])
    : Buffer.from([0x81, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
  socket.write(Buffer.concat([header, payload]));
}

function decodeMaskedClientFrame(buf) {
  if (buf.length < 6) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    len = buf.readUInt16BE(2);
    offset = 4;
  }
  const mask = masked ? buf.subarray(offset, offset + 4) : null;
  if (masked) offset += 4;
  if (buf.length < offset + len) return null;
  const data = Buffer.from(buf.subarray(offset, offset + len));
  if (mask) {
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
  }
  return { opcode, text: data.toString('utf8'), totalBytes: offset + len };
}


const ROOT_DIR = path.resolve(__dirname, '..', '..');

/**
 * Read public/index.html concatenated with extracted public/css/*.css and public/js/*.js
 * so frontend contract assertions verify the full shipped UI bundle.
 */
function readFrontendBundle(rootDir = ROOT_DIR) {
  const parts = [fs.readFileSync(path.join(rootDir, 'public', 'index.html'), 'utf8')];
  for (const sub of ['css', 'js']) {
    const dir = path.join(rootDir, 'public', sub);
    if (!fs.existsSync(dir)) continue;
    const ext = '.' + sub;
    const tag = sub === 'css' ? 'style' : 'script';
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(ext)).sort();
    for (const f of files) {
      parts.push(`<${tag}>\n${fs.readFileSync(path.join(dir, f), 'utf8')}\n</${tag}>`);
    }
  }
  return parts.join('\n');
}

module.exports = {
  ROOT_DIR,
  readFrontendBundle,
  APP_FUNCTION_PKG,
  AdbManager,
  AdbMirrorSession,
  AdbMusicMonitor,
  AdbMusicVisualizer,
  AnnexBStreamSplitter,
  CALL_STATE,
  CameraShareManager,
  ClipboardSyncManager,
  DEVICE_TYPES,
  DIALOG_TYPES,
  DeviceRegistry,
  ES_ERROR_MAP,
  EventEmitter,
  ExtScreenManager,
  FileManagerClient,
  HANDOFF_PC_ACTION,
  MEDIA_CONTROL_PREFIX,
  NOTE_ACTION_CODE,
  NOTE_WS_CODE,
  NoteMaodunCipher,
  PC_MODE_HASH_ID,
  PcModeManager,
  PcsuiteCallbackServer,
  QrConnectManager,
  SavedDevicesStore,
  ScrcpyAudioParser,
  ScrcpyMirrorSession,
  computeEffectiveScrcpyBitRate,
  buildScrcpyHighFpsCodecOptions,
  MAX_WEB10381_MIRROR_FPS,
  ScrcpyVideoParser,
  ScreenMirrorManager,
  SimpleWebSocket,
  TELECOM_EVENT,
  TaskRelayManager,
  VCAM_FRIENDLY_NAME,
  VivoAccountManager,
  VivoCalendarManager,
  VivoConnector,
  VivoEsAuthServer,
  VivoEsBridge,
  VivoEsServiceManager,
  VivoNotesManager,
  VivoRecorderManager,
  WebMirrorManager,
  analyzePcmSpectrum,
  assert,
  buildAvcCodecString,
  buildCalendarContentHash,
  buildEvdevGrabDex,
  buildNoteDocxBuffer,
  buildNoteMarkdownZipBuffer,
  buildPcConfigPayload,
  buildTouchGuardShellScript,
  buildTrackKey,
  buildWsServerFrame,
  classifyRecordCategory,
  classifyScrcpyError,
  compareNotesForDisplay,
  computeAlignedSize,
  createAppServer,
  createSingleFileTar,
  createZipBuffer,
  crypto,
  decodeEsFrame,
  decodeMaskedClientFrame,
  decodeStepTrace,
  encodeEsFrame,
  encodeScrcpyKeycode,
  encodeScrcpyScroll,
  encodeScrcpySetDisplayPower,
  encodeScrcpyStartApp,
  encodeScrcpyText,
  encodeScrcpyTouch,
  extractAdtsPayload,
  extractAnnexBPayload,
  extractMirrorAdtsPayload,
  extractH264Nalus,
  extractNotePlainText,
  extractTarResponseStream,
  formatBrandLabel,
  formatCalendarDisplayName,
  fs,
  generateToken,
  getActiveLanInterfaces,
  hasActiveTaskOnDisplay,
  hasVisibleWindowOnDisplay,
  http,
  inferAdbDeviceType,
  isCloudEventUuid,
  isDisplayPowerOffSupportedOutput,
  isLikelyImageBuffer,
  isPadModelHint,
  isPhysicalPowerKeyDownLine,
  isVivoFamilyBrand,
  listenWithRetry,
  mapPcModeAuthError,
  markdownToVnoteHtml,
  maskHostName,
  mergeLrcWithTranslation,
  net,
  normalizeFileItems,
  normalizeListPath,
  os,
  parseAdbDisplaySize,
  parseAdbForegroundPackage,
  parseAdbMdnsServices,
  parseAppFunctionOutput,
  parseCandidateIps,
  parseDeviceLyricsPayload,
  parseDfStorageOutput,
  parseDumpsysMediaSession,
  parseIncomingClipboardPayload,
  parseLrcLyrics,
  parsePlaybackStateData,
  parseScrcpyAppList,
  parseScrcpyNewDisplayIdFromLog,
  parseScrcpyVirtualDisplayId,
  parseSsdpPacket,
  parseTouchscreenEventPaths,
  parseWlanIpOutput,
  parseWmDensityOutput,
  parseWmSizeOutput,
  parseWsClientFrames,
  parseZipEntries,
  path,
  pickBestApkIconEntry,
  readImageDimensions,
  resolveAppDisplayName,
  resolveCalendarColorHex,
  resolveMarketName,
  resolveNextLoopModeAfterSwitch,
  resolveOfficialPcDeviceId,
  resolvePcReceiveDir,
  resolvePhysicalDir,
  rsaEncryptPid,
  sanitizeExportFileName,
  sendWsTextFrame,
  vnoteHtmlToMarkdown,
  vnoteHtmlToPlainText,
  zlib,
};
