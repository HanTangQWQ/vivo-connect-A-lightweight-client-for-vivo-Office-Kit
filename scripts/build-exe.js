'use strict';

const fs = require('fs');
const path = require('path');
const { packager } = require('@electron/packager');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(PROJECT_ROOT, '..');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const SRC_VIVOES = path.join(WORKSPACE_ROOT, 'pcsuite', 'vivoesService', 'x64');
const SRC_ADB = path.join(WORKSPACE_ROOT, 'pcsuite', 'adb_41');
const SRC_VIVOSCREEN = path.join(WORKSPACE_ROOT, 'pcsuite', 'vivoScreen');
const SRC_EXTSCREEN = path.join(WORKSPACE_ROOT, 'pcsuite', 'vivoExtScreen');

function copyDirSync(src, dest) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing source directory: ${src}`);
  }
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

async function build() {
  if (!fs.existsSync(SRC_VIVOES)) {
    throw new Error(`未找到 vivoesService/x64: ${SRC_VIVOES}`);
  }
  if (!fs.existsSync(SRC_ADB)) {
    throw new Error(`未找到 adb_41: ${SRC_ADB}`);
  }

  console.log('[build-exe] Packaging Electron app...');
  const appPaths = await packager({
    dir: PROJECT_ROOT,
    name: 'vivo-connect',
    platform: 'win32',
    arch: 'x64',
    out: DIST_DIR,
    asar: true,
    overwrite: true,
    ignore: [/^\/(dist|test|scripts|vendor)(\/|$)/],
  });

  if (!appPaths || appPaths.length === 0) {
    throw new Error('@electron/packager did not return output directory');
  }

  const outDir = appPaths[0];
  const resDir = path.join(outDir, 'resources');
  const destVivoes = path.join(resDir, 'vivoesService');
  const destAdb = path.join(resDir, 'adb');
  const destScreen = path.join(resDir, 'vivoScreen');
  const destExtScreen = path.join(resDir, 'vivoExtScreen');
  const srcScrcpyJar = path.join(PROJECT_ROOT, 'vendor', 'adb', 'scrcpy-server.jar');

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

  const exePath = path.join(outDir, 'vivo-connect.exe');
  const esExePath = path.join(destVivoes, 'vivoesService_x64.exe');
  const adbExePath = path.join(destAdb, 'adb.exe');
  const screenExePath = path.join(destScreen, 'vivoScreen.exe');
  const extExePath = path.join(destExtScreen, 'VivoExtScreen.exe');
  const scrcpyJarPath = path.join(destAdb, 'scrcpy-server.jar');

  for (const p of [exePath, esExePath, adbExePath, scrcpyJarPath, screenExePath, extExePath]) {
    if (!fs.existsSync(p)) {
      throw new Error(`Missing expected build artifact: ${p}`);
    }
    const mb = (fs.statSync(p).size / (1024 * 1024)).toFixed(2);
    console.log(`[build-exe] Verified: ${p} (${mb} MB)`);
  }

  console.log(`[build-exe] Build complete: ${exePath}`);
}

build().catch((err) => {
  console.error('[build-exe] FAILED:', err);
  process.exit(1);
});
