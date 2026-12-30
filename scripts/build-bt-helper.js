'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const SOURCE_PATH = path.join(__dirname, 'bt-helper', 'VivoBtHelper.cs');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'vendor', 'bt');
const OUTPUT_EXE = path.join(OUTPUT_DIR, 'vivo-bt-helper.exe');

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

function compileBtHelper({ force = false, quiet = false } = {}) {
  if (process.platform !== 'win32') {
    return '';
  }
  if (!fs.existsSync(SOURCE_PATH)) {
    throw new Error(`Missing bt-helper source: ${SOURCE_PATH}`);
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
    throw new Error('未找到 .NET Framework csc.exe，无法编译 vivo-bt-helper.exe');
  }

  if (!quiet) {
    console.log(`[build-bt-helper] Compiling ${path.basename(SOURCE_PATH)} -> ${OUTPUT_EXE}...`);
  }
  try {
    execFileSync(
      cscPath,
      ['/nologo', '/optimize+', '/platform:x64', `/out:${OUTPUT_EXE}`, SOURCE_PATH],
      { encoding: 'utf8', windowsHide: true }
    );
  } catch (err) {
    const out = `${err && err.stdout ? err.stdout : ''}\n${err && err.stderr ? err.stderr : ''}`.trim();
    throw new Error(`编译 VivoBtHelper.cs 失败${out ? `:\n${out}` : `: ${err && err.message ? err.message : err}`}`);
  }
  if (!fs.existsSync(OUTPUT_EXE)) {
    throw new Error('csc.exe finished without producing vivo-bt-helper.exe');
  }
  return OUTPUT_EXE;
}

if (require.main === module) {
  const force = process.argv.includes('--force');
  const out = compileBtHelper({ force });
  console.log(`[build-bt-helper] Ready: ${out}`);
}

module.exports = {
  SOURCE_PATH,
  OUTPUT_EXE,
  resolveCscPath,
  compileBtHelper,
};
