'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const SOURCE_PATH = path.join(__dirname, 'stylus-helper', 'VivoStylusHelper.cs');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'vendor', 'bt');
const OUTPUT_EXE = path.join(OUTPUT_DIR, 'vivo-stylus-helper.exe');

function resolveCscPath() {
  if (process.platform !== 'win32') return '';
  const winDir = process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function resolveWinMetadataDir() {
  const winDir = process.env.WINDIR || 'C:\\Windows';
  return path.join(winDir, 'System32', 'WinMetadata');
}

function resolveFrameworkDir(cscPath) {
  return path.dirname(cscPath);
}

function compileStylusHelper({ force = false, quiet = false } = {}) {
  if (process.platform !== 'win32') {
    return '';
  }
  if (!fs.existsSync(SOURCE_PATH)) {
    throw new Error(`Missing stylus-helper source: ${SOURCE_PATH}`);
  }
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const needsBuild =
    force ||
    !fs.existsSync(OUTPUT_EXE) ||
    fs.statSync(SOURCE_PATH).mtimeMs > fs.statSync(OUTPUT_EXE).mtimeMs;

  if (!needsBuild) {
    return OUTPUT_EXE;
  }

  const cscPath = resolveCscPath();
  if (!cscPath) {
    throw new Error('未找到 .NET Framework csc.exe，无法编译 vivo-stylus-helper.exe');
  }

  const fwDir = resolveFrameworkDir(cscPath);
  const winMdDir = resolveWinMetadataDir();
  const refs = [
    path.join(fwDir, 'System.Runtime.dll'),
    path.join(fwDir, 'System.Threading.Tasks.dll'),
    path.join(fwDir, 'System.Runtime.WindowsRuntime.dll'),
    path.join(fwDir, 'System.Runtime.InteropServices.WindowsRuntime.dll'),
    path.join(winMdDir, 'Windows.Devices.winmd'),
    path.join(winMdDir, 'Windows.Foundation.winmd'),
    path.join(winMdDir, 'Windows.Storage.winmd'),
  ];

  const missing = refs.filter((p) => !fs.existsSync(p));
  if (missing.length > 0) {
    throw new Error(`缺少 WinRT 编译引用文件: ${missing.join(', ')}`);
  }

  if (!quiet) {
    console.log(`[build-stylus-helper] Compiling ${path.basename(SOURCE_PATH)} -> ${OUTPUT_EXE}...`);
  }

  const args = [
    '/nologo',
    '/optimize+',
    '/platform:x64',
    `/out:${OUTPUT_EXE}`,
    ...refs.map((r) => `/r:${r}`),
    SOURCE_PATH,
  ];
  try {
    execFileSync(cscPath, args, { encoding: 'utf8', windowsHide: true });
  } catch (err) {
    const out = `${err && err.stdout ? err.stdout : ''}\n${err && err.stderr ? err.stderr : ''}`.trim();
    throw new Error(`编译 VivoStylusHelper.cs 失败${out ? `:\n${out}` : `: ${err && err.message ? err.message : err}`}`);
  }

  if (!fs.existsSync(OUTPUT_EXE)) {
    throw new Error('csc.exe finished without producing vivo-stylus-helper.exe');
  }
  return OUTPUT_EXE;
}

if (require.main === module) {
  const force = process.argv.includes('--force');
  const out = compileStylusHelper({ force });
  console.log(`[build-stylus-helper] Ready: ${out}`);
}

module.exports = {
  SOURCE_PATH,
  OUTPUT_EXE,
  resolveCscPath,
  compileStylusHelper,
};
