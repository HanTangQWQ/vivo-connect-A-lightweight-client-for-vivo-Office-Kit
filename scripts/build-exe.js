'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const asar = require('@electron/asar');
const { packager } = require('@electron/packager');
const { compileBtHelper } = require('./build-bt-helper');
const { compileStylusHelper } = require('./build-stylus-helper');
const { compileAudioHelper } = require('./build-audio-helper');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(PROJECT_ROOT, '..');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const APP_ICON_ICO = path.join(PROJECT_ROOT, 'assets', 'icon.ico');
const SRC_VIVOES = path.join(WORKSPACE_ROOT, 'pcsuite', 'vivoesService', 'x64');
const SRC_ADB = path.join(WORKSPACE_ROOT, 'pcsuite', 'adb_41');
const SRC_VIVOSCREEN = path.join(WORKSPACE_ROOT, 'pcsuite', 'vivoScreen');
const SRC_EXTSCREEN = path.join(WORKSPACE_ROOT, 'pcsuite', 'vivoExtScreen');
const SRC_VIVORELAY = path.join(WORKSPACE_ROOT, 'pcsuite', 'vivorelay');
const SRC_VIVOCAMERA = path.join(WORKSPACE_ROOT, 'pcsuite', 'vivoCamera');
const SRC_VDFS = path.join(WORKSPACE_ROOT, 'pcsuite', 'vdfs');
const SRC_VIVOCONTROL_DEPENDS = path.join(WORKSPACE_ROOT, 'pcsuite', 'vivoControl', 'depends');
const SRC_VIVOCONTROL_DRIVER_X64 = path.join(WORKSPACE_ROOT, 'pcsuite', 'drivers', 'x64', 'vivoControl');
const SRC_CAM_FILTER_X64 = path.join(WORKSPACE_ROOT, 'pcsuite', 'drivers', 'plugins', 'x64', 'camera', 'Filters.dll');
const SRC_CAM_FILTER_X86 = path.join(WORKSPACE_ROOT, 'pcsuite', 'drivers', 'plugins', 'win32', 'camera', 'Filters.dll');
const LOCAL_ELECTRON_DIST = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist');
const KEEP_LOCALES = new Set(['zh-cn.pak', 'en-us.pak']);

function pruneUnusedLocales(appDir, keepSet = KEEP_LOCALES) {
  const localesDir = path.join(appDir, 'locales');
  if (!fs.existsSync(localesDir)) {
    return { removedCount: 0, savedBytes: 0, kept: [] };
  }
  let removedCount = 0;
  let savedBytes = 0;
  const kept = [];
  for (const entry of fs.readdirSync(localesDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (!lower.endsWith('.pak')) continue;
    const filePath = path.join(localesDir, entry.name);
    if (keepSet.has(lower)) {
      kept.push(entry.name);
      continue;
    }
    try {
      savedBytes += fs.statSync(filePath).size;
      fs.rmSync(filePath, { force: true });
      removedCount += 1;
    } catch (_) {
      // ignore single file removal error
    }
  }
  kept.sort();
  return { removedCount, savedBytes, kept };
}

function copyDirSync(src, dest, shouldSkip = null) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing source directory: ${src}`);
  }
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (shouldSkip && shouldSkip(srcPath, entry)) continue;
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath, shouldSkip);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function resolveDepDir(depName, fromDir) {
  let cur = fromDir;
  while (cur) {
    const candidate = path.join(cur, 'node_modules', depName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  const rootCandidate = path.join(PROJECT_ROOT, 'node_modules', depName);
  if (fs.existsSync(path.join(rootCandidate, 'package.json'))) return rootCandidate;
  return '';
}

function copyProdDependencies(stageDir) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  const queue = Object.keys(rootPkg.dependencies || {}).map((name) => ({ name, fromDir: PROJECT_ROOT }));
  const visited = new Set();

  while (queue.length > 0) {
    const { name, fromDir } = queue.shift();
    if (visited.has(name)) continue;
    const depSrc = resolveDepDir(name, fromDir);
    if (!depSrc) continue;
    visited.add(name);

    const depDest = path.join(stageDir, 'node_modules', name);
    fs.mkdirSync(path.dirname(depDest), { recursive: true });
    copyDirSync(depSrc, depDest);

    const depPkg = JSON.parse(fs.readFileSync(path.join(depSrc, 'package.json'), 'utf8'));
    const childDeps = {
      ...(depPkg.dependencies || {}),
      ...(depPkg.optionalDependencies || {}),
    };
    for (const childName of Object.keys(childDeps)) {
      if (!visited.has(childName)) {
        queue.push({ name: childName, fromDir: depSrc });
      }
    }
  }
}

async function cleanDirWithRetry(targetDir) {
  try {
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
    return;
  } catch (err) {
    if (!err || (err.code !== 'EPERM' && err.code !== 'EBUSY')) {
      throw err;
    }
    const bundledAdb = path.join(targetDir, 'resources', 'adb', 'adb.exe');
    if (fs.existsSync(bundledAdb)) {
      console.log('[build-exe] Detected locked output dir; stopping bundled adb server...');
      try {
        execFileSync(bundledAdb, ['kill-server'], { timeout: 4000, windowsHide: true, stdio: 'ignore' });
      } catch (_) {}
    }
    await new Promise((r) => setTimeout(r, 350));
    try {
      fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
    } catch (retryErr) {
      if (retryErr && (retryErr.code === 'EPERM' || retryErr.code === 'EBUSY')) {
        throw new Error(
          `清理旧打包目录失败（文件被占用，请先完全退出托盘中的 vivo-connect.exe 或占用 ${targetDir} 的进程后重试）: ${retryErr.message}`
        );
      }
      throw retryErr;
    }
  }
}

async function packageOfflineFromLocalElectron() {
  const outDir = path.join(DIST_DIR, 'vivo-connect-win32-x64');
  await cleanDirWithRetry(outDir);
  fs.mkdirSync(DIST_DIR, { recursive: true });

  console.log('[build-exe] Copying local Electron runtime from node_modules/electron/dist...');
  copyDirSync(LOCAL_ELECTRON_DIST, outDir);

  const rawExe = path.join(outDir, 'electron.exe');
  const targetExe = path.join(outDir, 'vivo-connect.exe');
  if (fs.existsSync(rawExe)) {
    fs.renameSync(rawExe, targetExe);
  }
  if (fs.existsSync(APP_ICON_ICO)) {
    const destIconPath = path.join(outDir, 'resources', 'icon.ico');
    fs.mkdirSync(path.dirname(destIconPath), { recursive: true });
    fs.copyFileSync(APP_ICON_ICO, destIconPath);
    try {
      const { resedit } = require('@electron/packager/dist/resedit');
      console.log('[build-exe] Embedding application icon into vivo-connect.exe...');
      await resedit(targetExe, { iconPath: APP_ICON_ICO });
    } catch (err) {
      console.warn(`[build-exe] Failed to embed icon via resedit: ${err && err.message ? err.message : err}`);
    }
  }
  const defaultAsar = path.join(outDir, 'resources', 'default_app.asar');
  if (fs.existsSync(defaultAsar)) {
    fs.rmSync(defaultAsar, { force: true });
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-connect-asar-stage-'));
  try {
    for (const fileName of ['package.json', 'LICENSE']) {
      const src = path.join(PROJECT_ROOT, fileName);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(stageDir, fileName));
    }
    for (const dirName of ['electron', 'public', 'src']) {
      copyDirSync(path.join(PROJECT_ROOT, dirName), path.join(stageDir, dirName));
    }
    const requiredStagedArtifacts = [
      'src/server-http-utils.js',
      'src/buffer-queue.js',
      'src/routes/ai-and-app-routes.js',
      'public/css/app.css',
      'public/js/01-core-state-and-settings.js',
      'public/js/06-search-and-music-island.js',
    ];
    for (const rel of requiredStagedArtifacts) {
      const target = path.join(stageDir, rel);
      if (!fs.existsSync(target)) {
        throw new Error(`Missing required split runtime artifact in ASAR stage: ${rel}`);
      }
    }
    copyProdDependencies(stageDir);

    const appAsarPath = path.join(outDir, 'resources', 'app.asar');
    console.log('[build-exe] Building resources/app.asar...');
    await asar.createPackage(stageDir, appAsarPath);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  return outDir;
}

async function build() {
  if (!fs.existsSync(SRC_VIVOES)) {
    throw new Error(`未找到 vivoesService/x64: ${SRC_VIVOES}`);
  }
  if (!fs.existsSync(SRC_ADB)) {
    throw new Error(`未找到 adb_41: ${SRC_ADB}`);
  }

  let outDir = '';
  if (fs.existsSync(path.join(LOCAL_ELECTRON_DIST, 'electron.exe'))) {
    outDir = await packageOfflineFromLocalElectron();
  } else {
    console.log('[build-exe] Packaging Electron app...');
    const appPaths = await packager({
      dir: PROJECT_ROOT,
      name: 'vivo-connect',
      platform: 'win32',
      arch: 'x64',
      out: DIST_DIR,
      icon: fs.existsSync(APP_ICON_ICO) ? APP_ICON_ICO : undefined,
      asar: true,
      overwrite: true,
      ignore: [
        /^\/(dist|test|scripts|vendor|data|release|docs|screenshots|remote-pc|\.git|\.codegraph|\.claude|\.cursor|\.gemini|\.agents)(\/|$)/,
        /^\/\.env(\.|$)/,
        /^\/(vivo-connect-logs-|code-review-report)/i,
        /\.(log|bak|iss)$/i,
      ],
    });
    if (!appPaths || appPaths.length === 0) {
      throw new Error('@electron/packager did not return output directory');
    }
    outDir = appPaths[0];
  }
  const localeStats = pruneUnusedLocales(outDir);
  if (localeStats.removedCount > 0) {
    const savedMb = (localeStats.savedBytes / (1024 * 1024)).toFixed(2);
    console.log(`[build-exe] Pruned ${localeStats.removedCount} unused Chromium locales (~${savedMb} MB), kept: ${localeStats.kept.join(', ')}`);
  }
  const resDir = path.join(outDir, 'resources');
  const destVivoes = path.join(resDir, 'vivoesService');
  const destAdb = path.join(resDir, 'adb');
  const destScreen = path.join(resDir, 'vivoScreen');
  const destExtScreen = path.join(resDir, 'vivoExtScreen');
  const destVivorelay = path.join(resDir, 'vivorelay');
  const destVivoCamera = path.join(resDir, 'vivoCamera');
  const destCamDrivers = path.join(resDir, 'drivers', 'camera');
  const destBtHelperDir = path.join(resDir, 'bt');
  const destAudioHelperDir = path.join(resDir, 'audio');
  const srcScrcpyJar = path.join(PROJECT_ROOT, 'vendor', 'adb', 'scrcpy-server.jar');
  const srcBtHelperExe = compileBtHelper({ quiet: false });
  const srcStylusHelperExe = compileStylusHelper({ quiet: false });
  const srcAudioHelperExe = compileAudioHelper({ quiet: false });

  console.log('[build-exe] Copying lightweight vivoesService (~17MB)...');
  copyDirSync(SRC_VIVOES, destVivoes);

  console.log('[build-exe] Copying ADB tools (~2MB)...');
  copyDirSync(SRC_ADB, destAdb);
  if (fs.existsSync(srcScrcpyJar)) {
    fs.copyFileSync(srcScrcpyJar, path.join(destAdb, 'scrcpy-server.jar'));
  }

  console.log('[build-exe] Copying vivoScreen...');
  copyDirSync(SRC_VIVOSCREEN, destScreen);

  console.log('[build-exe] Copying vivoExtScreen...');
  copyDirSync(SRC_EXTSCREEN, destExtScreen);

  console.log('[build-exe] Copying vivorelay...');
  copyDirSync(SRC_VIVORELAY, destVivorelay);

  console.log('[build-exe] Copying vivoCamera...');
  copyDirSync(SRC_VIVOCAMERA, destVivoCamera);

  const destVdfs = path.join(resDir, 'vdfs');
  let hasVdfs = false;
  if (fs.existsSync(SRC_VDFS)) {
    console.log('[build-exe] Copying vdfs...');
    copyDirSync(SRC_VDFS, destVdfs);
    hasVdfs = true;
  }

  const destVivoControlDepends = path.join(resDir, 'vivoControl', 'depends');
  let hasVivoControl = false;
  if (fs.existsSync(SRC_VIVOCONTROL_DEPENDS)) {
    console.log('[build-exe] Copying vivoControl/depends (Remote PC service)...');
    copyDirSync(SRC_VIVOCONTROL_DEPENDS, destVivoControlDepends, (srcPath, entry) => {
      const lower = entry.name.toLowerCase();
      if (entry.isDirectory() && lower === 'x32') return true;
      if (lower === 'winmemorycleaner.exe' || lower === 'vivo_remote_watch.xml' || lower.endsWith('.log')) return true;
      return false;
    });
    hasVivoControl = fs.existsSync(path.join(destVivoControlDepends, 'vivo_remote_service.exe'))
      && fs.existsSync(path.join(destVivoControlDepends, 'x64', 'vivo_rtc.dll'));
  }
  if (fs.existsSync(SRC_VIVOCONTROL_DRIVER_X64)) {
    console.log('[build-exe] Copying vivoControl x64 driver...');
    copyDirSync(SRC_VIVOCONTROL_DRIVER_X64, path.join(resDir, 'drivers', 'vivoControl', 'x64'));
  }

  if (fs.existsSync(SRC_CAM_FILTER_X64)) {
    const x64Dir = path.join(destCamDrivers, 'x64');
    fs.mkdirSync(x64Dir, { recursive: true });
    fs.copyFileSync(SRC_CAM_FILTER_X64, path.join(x64Dir, 'Filters.dll'));
  }
  if (fs.existsSync(SRC_CAM_FILTER_X86)) {
    const x86Dir = path.join(destCamDrivers, 'win32');
    fs.mkdirSync(x86Dir, { recursive: true });
    fs.copyFileSync(SRC_CAM_FILTER_X86, path.join(x86Dir, 'Filters.dll'));
  }

  if (srcBtHelperExe && fs.existsSync(srcBtHelperExe)) {
    fs.mkdirSync(destBtHelperDir, { recursive: true });
    fs.copyFileSync(srcBtHelperExe, path.join(destBtHelperDir, 'vivo-bt-helper.exe'));
  }
  if (srcStylusHelperExe && fs.existsSync(srcStylusHelperExe)) {
    fs.mkdirSync(destBtHelperDir, { recursive: true });
    fs.copyFileSync(srcStylusHelperExe, path.join(destBtHelperDir, 'vivo-stylus-helper.exe'));
  }
  if (srcAudioHelperExe && fs.existsSync(srcAudioHelperExe)) {
    fs.mkdirSync(destAudioHelperDir, { recursive: true });
    fs.copyFileSync(srcAudioHelperExe, path.join(destAudioHelperDir, 'vivo-audio-loopback-helper.exe'));
  }

  const exePath = path.join(outDir, 'vivo-connect.exe');
  const esExePath = path.join(destVivoes, 'vivoesService_x64.exe');
  const adbExePath = path.join(destAdb, 'adb.exe');
  const screenExePath = path.join(destScreen, 'vivoScreen.exe');
  const pcModeExePath = path.join(destScreen, 'PCMode.exe');
  const extExePath = path.join(destExtScreen, 'VivoExtScreen.exe');
  const relayExePath = path.join(destVivorelay, 'vivorelay.exe');
  const camExePath = path.join(destVivoCamera, 'vCamera.exe');
  const camFilterX64Path = path.join(destCamDrivers, 'x64', 'Filters.dll');
  const scrcpyJarPath = path.join(destAdb, 'scrcpy-server.jar');
  const btHelperExePath = path.join(destBtHelperDir, 'vivo-bt-helper.exe');
  const stylusHelperExePath = path.join(destBtHelperDir, 'vivo-stylus-helper.exe');
  const audioHelperExePath = path.join(destAudioHelperDir, 'vivo-audio-loopback-helper.exe');

  const expectedArtifacts = [exePath, esExePath, adbExePath, scrcpyJarPath, screenExePath, pcModeExePath, extExePath, relayExePath, camExePath, camFilterX64Path, btHelperExePath, stylusHelperExePath];
  if (srcAudioHelperExe && fs.existsSync(srcAudioHelperExe)) {
    expectedArtifacts.push(audioHelperExePath);
  }
  if (hasVdfs) {
    expectedArtifacts.push(path.join(destVdfs, 'vdfs.exe'), path.join(destVdfs, 'vdfsServer.exe'));
  }
  if (hasVivoControl) {
    expectedArtifacts.push(
      path.join(destVivoControlDepends, 'vivo_remote_service.exe'),
      path.join(destVivoControlDepends, 'x64', 'vivo_rtc.dll'),
      path.join(destVivoControlDepends, 'eXosip.dll')
    );
  }

  for (const p of expectedArtifacts) {
    if (!fs.existsSync(p)) {
      throw new Error(`Missing expected build artifact: ${p}`);
    }
    const mb = (fs.statSync(p).size / (1024 * 1024)).toFixed(2);
    console.log(`[build-exe] Verified: ${p} (${mb} MB)`);
  }

  console.log(`[build-exe] Build complete: ${exePath}`);
}

if (require.main === module) {
  build().catch((err) => {
    console.error('[build-exe] FAILED:', err);
    process.exit(1);
  });
}

module.exports = {
  KEEP_LOCALES,
  pruneUnusedLocales,
  build,
};
