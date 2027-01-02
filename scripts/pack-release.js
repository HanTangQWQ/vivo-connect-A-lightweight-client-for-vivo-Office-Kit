'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_APP_DIR = path.join(PROJECT_ROOT, 'dist', 'vivo-connect-win32-x64');
const RELEASE_DIR = path.join(PROJECT_ROOT, 'release');
const BUILD_EXE_SCRIPT = path.join(__dirname, 'build-exe.js');

const PROPRIETARY_RESOURCE_DIRS = [
  'vivoesService',
  'vivoScreen',
  'vivoExtScreen',
  'vivorelay',
  'vivoCamera',
  'vivoControl',
  'vdfs',
  'drivers',
];

function parseArgs(argv) {
  const opts = {
    full: false,
    skipBuild: false,
    tag: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] || '').trim();
    if (arg === '--full') {
      opts.full = true;
    } else if (arg === '--skip-build') {
      opts.skipBuild = true;
    } else if (arg.startsWith('--tag=')) {
      opts.tag = arg.slice('--tag='.length).trim();
    } else if (arg === '--tag' && argv[i + 1]) {
      opts.tag = String(argv[i + 1]).trim();
      i += 1;
    }
  }
  return opts;
}

function readPackageVersion() {
  const pkgPath = path.join(PROJECT_ROOT, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return String(pkg.version || '0.1.0').trim();
}

function sanitizeTag(rawTag) {
  const fallback = `v${readPackageVersion()}`;
  const raw = String(rawTag || process.env.VIVO_RELEASE_TAG || fallback).trim() || fallback;
  const cleaned = raw.replace(/[<>:"/\\|?*\s]+/g, '-');
  return cleaned.startsWith('v') ? cleaned : `v${cleaned}`;
}

function sleepMs(ms) {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, Math.max(0, ms));
}

function stopOccupyingProcesses(distDir) {
  if (process.platform !== 'win32') return;
  const resolvedDist = path.resolve(distDir).replace(/[\\\/]+$/, '') + '\\';
  const escapedDist = resolvedDist.replace(/'/g, "''");
  const psScript = [
    "$names = @('vivo-connect','vivo-bt-helper','vivo-stylus-helper','vivo-audio-loopback-helper','vCamera','PCMode','vivoScreen','VivoExtScreen','vivorelay','vdfs','vdfsServer','vivo_remote_service','vivoesService_x64')",
    `$distPrefix = '${escapedDist}'`,
    'foreach ($n in $names) { Get-Process -Name $n -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($distPrefix, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue }',
  ].join('; ');

  spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
    stdio: 'ignore',
  });

  const distAdb = path.join(distDir, 'resources', 'adb', 'adb.exe');
  if (fs.existsSync(distAdb)) {
    spawnSync(distAdb, ['kill-server'], { stdio: 'ignore' });
  }
  sleepMs(600);
}

function copyDirSync(src, dest) {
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

function buildSetupComponentsScript() {
  return [
    'param(',
    "    [string]$PcsuiteDir = '',",
    '    [switch]$FromInstaller',
    ')',
    '',
    '$ErrorActionPreference = "Stop"',
    '$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path',
    '$ResDir = Join-Path $AppDir "resources"',
    '',
    'function Test-PcsuiteDir([string]$Candidate) {',
    '    if ([string]::IsNullOrWhiteSpace($Candidate)) { return $false }',
    '    return (Test-Path (Join-Path $Candidate "vivoesService\\x64\\vivoesService_x64.exe"))',
    '}',
    '',
    'function Find-PcsuiteDir {',
    '    $candidates = New-Object System.Collections.Generic.List[string]',
    '    $candidates.Add((Join-Path ${env:ProgramFiles} "vivo\\pcsuite"))',
    '    if (${env:ProgramFiles(x86)}) { $candidates.Add((Join-Path ${env:ProgramFiles(x86)} "vivo\\pcsuite")) }',
    '    $candidates.Add("C:\\vivo\\pcsuite")',
    '    $candidates.Add("D:\\vivo\\pcsuite")',
    '    $candidates.Add("E:\\vivo\\pcsuite")',
    '    $candidates.Add((Join-Path (Split-Path -Parent $AppDir) "pcsuite"))',
    '',
    '    $regRoots = @(',
    '        "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*",',
    '        "HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*",',
    '        "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*"',
    '    )',
    '    foreach ($root in $regRoots) {',
    '        try {',
    '            Get-ItemProperty $root -ErrorAction SilentlyContinue | Where-Object {',
    '                ($_.DisplayName -match "vivo.*办公套件|pcsuite") -or ($_.InstallLocation -match "pcsuite")',
    '            } | ForEach-Object {',
    '                if ($_.InstallLocation) { $candidates.Add($_.InstallLocation.TrimEnd("\\")) }',
    '                if ($_.DisplayIcon) {',
    '                    $iconPath = ($_.DisplayIcon -split ",")[0].Trim([char]34)',
    '                    if (Test-Path $iconPath) { $candidates.Add((Split-Path -Parent $iconPath)) }',
    '                }',
    '            }',
    '        } catch {}',
    '    }',
    '',
    '    try {',
    '        Get-Process -Name "vivoesService_x64" -ErrorAction SilentlyContinue | ForEach-Object {',
    '            if ($_.Path) {',
    '                $p = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $_.Path))',
    '                if ($p) { $candidates.Add($p) }',
    '            }',
    '        }',
    '    } catch {}',
    '',
    '    foreach ($c in $candidates) {',
    '        if (Test-PcsuiteDir $c) { return (Resolve-Path $c).Path }',
    '    }',
    '    return ""',
    '}',
    '',
    'if (-not (Test-PcsuiteDir $PcsuiteDir)) {',
    '    $PcsuiteDir = Find-PcsuiteDir',
    '}',
    '',
    'while (-not (Test-PcsuiteDir $PcsuiteDir)) {',
    '    Write-Host "未自动检测到官方 vivo 办公套件 (pcsuite) 安装目录。" -ForegroundColor Yellow',
    '    $inputPath = Read-Host "请输入 pcsuite 目录路径（例如 D:\\vivo\\pcsuite，回车跳过）"',
    '    if ([string]::IsNullOrWhiteSpace($inputPath)) {',
    '        if ($FromInstaller) {',
    '            Write-Host "[setup] 已跳过组件同步。后续可在开始菜单运行「同步官方组件」。" -ForegroundColor Yellow',
    '            exit 0',
    '        }',
    '        throw "未提供有效的 pcsuite 目录，已取消同步。"',
    '    }',
    '    $PcsuiteDir = $inputPath.Trim().Trim([char]34)',
    '}',
    '',
    'Write-Host "[setup] 使用官方套件目录: $PcsuiteDir" -ForegroundColor Cyan',
    '',
    '$resPrefix = $ResDir.TrimEnd("\\") + "\\"',
    'Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($resPrefix, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue',
    '$existingAdb = Join-Path $ResDir "adb\\adb.exe"',
    'if (Test-Path -LiteralPath $existingAdb) { try { & $existingAdb kill-server 2>$null | Out-Null } catch {} }',
    '',
    '$synced = New-Object System.Collections.Generic.List[string]',
    'function Copy-ComponentDir([string]$SrcRel, [string]$DestRel, [string]$Label, [string[]]$ExcludeNames = @()) {',
    '    $src = Join-Path $PcsuiteDir $SrcRel',
    '    $dst = Join-Path $ResDir $DestRel',
    '    if (-not (Test-Path -LiteralPath $src)) {',
    '        Write-Host "[warn] 跳过缺失目录: $src" -ForegroundColor Yellow',
    '        return',
    '    }',
    '    New-Item -ItemType Directory -Force -Path $dst | Out-Null',
    '    Get-ChildItem -LiteralPath $src -Force | Where-Object {',
    '        $name = $_.Name',
    '        if ($ExcludeNames -contains $name) { return $false }',
    '        if ($name -like "*.log") { return $false }',
    '        return $true',
    '    } | ForEach-Object {',
    '        Copy-Item -LiteralPath $_.FullName -Destination $dst -Recurse -Force',
    '    }',
    '    $synced.Add($Label)',
    '}',
    '',
    'Copy-ComponentDir "vivoesService\\x64" "vivoesService" "vivoesService_x64"',
    'if (Test-Path (Join-Path $PcsuiteDir "adb_41\\adb.exe")) {',
    '    Copy-ComponentDir "adb_41" "adb" "adb (adb_41)"',
    '} elseif (Test-Path (Join-Path $PcsuiteDir "adb\\adb.exe")) {',
    '    Copy-ComponentDir "adb" "adb" "adb"',
    '} else {',
    '    Write-Host "[warn] 未找到 adb.exe，保留现有 scrcpy-server.jar" -ForegroundColor Yellow',
    '}',
    'Copy-ComponentDir "vivoScreen" "vivoScreen" "vivoScreen + PCMode"',
    'Copy-ComponentDir "vivoExtScreen" "vivoExtScreen" "VivoExtScreen"',
    'Copy-ComponentDir "vivorelay" "vivorelay" "vivorelay"',
    'Copy-ComponentDir "vivoCamera" "vivoCamera" "vCamera"',
    'Copy-ComponentDir "vivoControl\\depends" "vivoControl\\depends" "vivoControl (远控核心)" @("x32", "winmemorycleaner.exe", "vivo_remote_watch.xml")',
    'Copy-ComponentDir "drivers\\x64\\vivoControl" "drivers\\vivoControl\\x64" "vivoControl-driver(x64)"',
    'Copy-ComponentDir "vdfs" "vdfs" "vdfs"',
    '',
    'foreach ($arch in @("x64", "win32")) {',
    '    $srcFilter = Join-Path $PcsuiteDir "drivers\\plugins\\$arch\\camera\\Filters.dll"',
    '    if (Test-Path $srcFilter) {',
    '        $dstFilterDir = Join-Path $ResDir "drivers\\camera\\$arch"',
    '        New-Item -ItemType Directory -Force -Path $dstFilterDir | Out-Null',
    '        Copy-Item -LiteralPath $srcFilter -Destination (Join-Path $dstFilterDir "Filters.dll") -Force',
    '        $synced.Add("camera-driver($arch)")',
    '    }',
    '}',
    '',
    'Write-Host ""',
    'Write-Host ("[setup] 组件同步完成: " + ($synced -join ", ")) -ForegroundColor Green',
    'Write-Host "[setup] 现在可运行 vivo-connect.exe。"',
    'Write-Host ""',
    'Write-Host "【卸载官方 vivo 办公套件注意事项】" -ForegroundColor Yellow',
    'Write-Host "1. 请务必确认本次组件同步已完成，再卸载官方 vivo 办公套件。"',
    'Write-Host "2. 卸载官方套件后重启 vivo 轻连，点击首页横幅「管理员授权启动（设为自启）」，将 vivoesService 系统服务重新指向当前 resources 目录。"',
    'Write-Host "3. 若使用共享摄像头，卸载后请在「共享摄像头」页重新点击「注册驱动」；若 Dokan2 被卸载，虚拟磁盘可切换为免驱动 WebDAV 模式。"',
    'if ($FromInstaller) { Start-Sleep -Milliseconds 1200 }',
  ].join('\r\n') + '\r\n';
}

function buildReleaseReadmeText(tag) {
  return [
    `vivo 轻连 (${tag}) — 公开版运行说明`,
    '========================================',
    '',
    '本公开 Release 压缩包遵循开源合规原则，不包含 vivo 官方闭源二进制与驱动文件：',
    '  - vivoesService_x64.exe',
    '  - adb.exe（已保留 Apache-2.0 协议的 scrcpy-server.jar）',
    '  - vivoScreen.exe / PCMode.exe',
    '  - VivoExtScreen.exe',
    '  - vivorelay.exe',
    '  - vCamera.exe / Filters.dll',
    '  - vivoControl\\depends（可选，用于内置远控 PC 服务）',
    '  - vdfs.exe / vdfsServer.exe / dokan2.dll（可选，无此组件时仍可使用内置 WebDAV 虚拟盘符）',
    '',
    '首次使用请按以下步骤补齐组件：',
    '1. 在本机安装官方「vivo 办公套件」，或准备已解压的 pcsuite 目录。',
    '2. 右键「使用 PowerShell 运行」本目录中的 setup-components.ps1，或在 PowerShell 执行：',
    '     .\\setup-components.ps1',
    '   （如需手动指定路径：.\\setup-components.ps1 -PcsuiteDir "D:\\vivo\\pcsuite"）',
    '3. 等待脚本同步完成后，双击 vivo-connect.exe 即可启动。',
    '',
    '手动拷贝对应关系（相对于本程序目录）：',
    '  - pcsuite\\vivoesService\\x64\\*               -> resources\\vivoesService\\',
    '  - pcsuite\\adb_41\\*（或 adb\\*）              -> resources\\adb\\（保留 scrcpy-server.jar）',
    '  - pcsuite\\vivoScreen\\*                      -> resources\\vivoScreen\\',
    '  - pcsuite\\vivoExtScreen\\*                   -> resources\\vivoExtScreen\\',
    '  - pcsuite\\vivorelay\\*                       -> resources\\vivorelay\\',
    '  - pcsuite\\vivoCamera\\*                      -> resources\\vivoCamera\\',
    '  - pcsuite\\vivoControl\\depends\\*（可选）         -> resources\\vivoControl\\depends\\',
    '  - pcsuite\\drivers\\x64\\vivoControl\\*（可选）     -> resources\\drivers\\vivoControl\\x64\\',
    '  - pcsuite\\vdfs\\*（可选）                       -> resources\\vdfs\\',
    '  - pcsuite\\drivers\\plugins\\x64\\camera\\Filters.dll   -> resources\\drivers\\camera\\x64\\Filters.dll',
    '  - pcsuite\\drivers\\plugins\\win32\\camera\\Filters.dll -> resources\\drivers\\camera\\win32\\Filters.dll',
    '',
    '卸载官方套件注意事项：',
    '1. 使用 nobin 版时，务必先运行 setup-components.ps1 完成组件同步，再卸载官方 vivo 办公套件；',
    '   否则 resources 目录为空，卸载后核心组件（vivoesService / adb / 投屏 / 协同 / 相机等）将缺失。',
    '2. 同步完成后再卸载官方套件，重启 vivo 轻连并点击首页横幅「管理员授权启动（设为自启）」，',
    '   将 vivoesService 系统服务重新指向当前 resources\\vivoesService\\vivoesService_x64.exe。',
    '3. 若使用共享摄像头，卸载官方套件后请在「共享摄像头」页重新点击「注册驱动」修复 Filters.dll 注册表路径；',
    '   若 Dokan2 驱动随官方套件被卸载，虚拟磁盘可切换为免驱动 WebDAV 模式继续使用。',
  ].join('\r\n') + '\r\n';
}

function createZipArchive(sourceDir, zipPath) {
  const tarRes = spawnSync('tar.exe', ['-a', '-c', '-f', zipPath, '-C', sourceDir, '.'], {
    stdio: 'inherit',
  });
  if (!tarRes.error && tarRes.status === 0 && fs.existsSync(zipPath)) {
    return;
  }

  console.warn('[pack-release] tar.exe 打包未成功，回退到 PowerShell Compress-Archive...');
  const escapedSrc = path.join(sourceDir, '*').replace(/'/g, "''");
  const escapedZip = zipPath.replace(/'/g, "''");
  const psRes = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Compress-Archive -Path '${escapedSrc}' -DestinationPath '${escapedZip}' -Force`,
    ],
    { stdio: 'inherit' }
  );
  if (psRes.status !== 0 || !fs.existsSync(zipPath)) {
    throw new Error(`创建压缩包失败: ${zipPath}`);
  }
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tag = sanitizeTag(opts.tag);
  const exePath = path.join(DIST_APP_DIR, 'vivo-connect.exe');

  stopOccupyingProcesses(DIST_APP_DIR);

  if (opts.skipBuild && fs.existsSync(exePath)) {
    console.log(`[pack-release] 跳过编译，复用现有构建: ${exePath}`);
  } else {
    console.log('[pack-release] 先执行 build-exe.js 生成独立运行目录...');
    const buildRes = spawnSync(process.execPath, [BUILD_EXE_SCRIPT], { stdio: 'inherit' });
    if (buildRes.status !== 0) {
      throw new Error(`build-exe.js failed with exit code ${buildRes.status}`);
    }
    stopOccupyingProcesses(DIST_APP_DIR);
  }

  if (!fs.existsSync(exePath)) {
    throw new Error(`未找到打包产物: ${exePath}`);
  }

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  const suffix = opts.full ? 'full' : 'nobin';
  const zipName = `vivo-connect-${tag}-win32-x64-${suffix}.zip`;
  const zipPath = path.join(RELEASE_DIR, zipName);
  const shaPath = `${zipPath}.sha256`;

  fs.rmSync(zipPath, { force: true });
  fs.rmSync(shaPath, { force: true });

  let stageDir = '';
  try {
    let sourceDir = DIST_APP_DIR;
    if (!opts.full) {
      stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivo-connect-release-'));
      copyDirSync(DIST_APP_DIR, stageDir);

      const resDir = path.join(stageDir, 'resources');
      for (const rel of PROPRIETARY_RESOURCE_DIRS) {
        fs.rmSync(path.join(resDir, rel), { recursive: true, force: true });
      }
      const adbDir = path.join(resDir, 'adb');
      if (fs.existsSync(adbDir)) {
        for (const entry of fs.readdirSync(adbDir, { withFileTypes: true })) {
          if (entry.name.toLowerCase() !== 'scrcpy-server.jar') {
            fs.rmSync(path.join(adbDir, entry.name), { recursive: true, force: true });
          }
        }
      }
      fs.writeFileSync(path.join(stageDir, 'setup-components.ps1'), `\uFEFF${buildSetupComponentsScript()}`, 'utf8');
      fs.writeFileSync(path.join(stageDir, 'README-RELEASE.txt'), `\uFEFF${buildReleaseReadmeText(tag)}`, 'utf8');
      sourceDir = stageDir;
      console.log('[pack-release] 已清理官方闭源组件，仅保留 Electron 运行时、app.asar 与 scrcpy-server.jar。');
    } else {
      console.log('[pack-release] 完整模式：将包含 dist 中的官方套件二进制与驱动组件。');
    }

    console.log(`[pack-release] 正在打包 ${zipName}...`);
    createZipArchive(sourceDir, zipPath);
  } finally {
    if (stageDir) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  const sha256 = await computeFileSha256(zipPath);
  fs.writeFileSync(shaPath, `${sha256} *${zipName}\n`, 'utf8');
  const sizeMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(2);

  console.log(`[pack-release] 完成: ${zipPath} (${sizeMb} MB)`);
  console.log(`[pack-release] SHA256: ${sha256}`);
  console.log(`[pack-release] 校验文件: ${shaPath}`);
  if (opts.full) {
    console.warn('[pack-release] 注意: *-full.zip 包含 vivo 官方闭源组件，仅建议用于个人备份或私有分发。');
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[pack-release] FAILED:', err.message || err);
    process.exit(1);
  });
}

module.exports = {
  PROPRIETARY_RESOURCE_DIRS,
  readPackageVersion,
  sanitizeTag,
  stopOccupyingProcesses,
  copyDirSync,
  buildSetupComponentsScript,
  buildReleaseReadmeText,
  computeFileSha256,
};
