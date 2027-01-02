'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PC_LOCAL_SERIAL = 'pc:local';

const PC_MUSIC_APP_NAMES = Object.freeze([
  ['cloudmusic', '网易云音乐'],
  ['netease', '网易云音乐'],
  ['qqmusic', 'QQ 音乐'],
  ['kugou', '酷狗音乐'],
  ['kwmusic', '酷我音乐'],
  ['kuwo', '酷我音乐'],
  ['spotify', 'Spotify'],
  ['applemusic', 'Apple Music'],
  ['itunes', 'Apple Music'],
  ['zunemusic', 'Windows 媒体播放器'],
  ['mediaplayer', 'Windows 媒体播放器'],
  ['music.ui', 'Windows 媒体播放器'],
  ['yesplaymusic', 'YesPlayMusic'],
  ['lx-music', '落雪音乐'],
  ['lxmusic', '落雪音乐'],
  ['qishui', '汽水音乐'],
  ['sodamusic', '汽水音乐'],
  ['soda', '汽水音乐'],
  ['luna', '汽水音乐'],
  ['foobar2000', 'foobar2000'],
  ['potplayer', 'PotPlayer'],
  ['bilibili', '哔哩哔哩'],
  ['msedge', 'Edge 浏览器'],
  ['chrome', 'Chrome 浏览器'],
  ['firefox', 'Firefox 浏览器'],
  ['vlc', 'VLC 播放器'],
  ['aimp', 'AIMP'],
  ['musicbee', 'MusicBee'],
]);

function resolvePcAppDisplayName(sourceAppId = '') {
  const raw = String(sourceAppId || '').trim();
  if (!raw) return '';
  const low = raw.toLowerCase();
  for (const [needle, label] of PC_MUSIC_APP_NAMES) {
    if (low.includes(needle)) return label;
  }
  const bangIdx = raw.lastIndexOf('!');
  let cleaned = bangIdx >= 0 && bangIdx < raw.length - 1 ? raw.slice(bangIdx + 1) : raw;
  const slashIdx = Math.max(cleaned.lastIndexOf('\\'), cleaned.lastIndexOf('/'));
  if (slashIdx >= 0 && slashIdx < cleaned.length - 1) cleaned = cleaned.slice(slashIdx + 1);
  cleaned = cleaned.replace(/\.exe$/i, '').replace(/_[a-z0-9]{13}$/i, '').trim();
  return cleaned || raw;
}

function parsePcMusicResponseLine(line) {
  const s = String(line || '').trim();
  if (!s || s[0] !== '{') return null;
  try {
    const obj = JSON.parse(s);
    if (!obj || typeof obj !== 'object') return null;
    return obj;
  } catch (_) {
    return null;
  }
}

const SMTC_WORKER_PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IInputStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
$asStreamForRead = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [type[]]@([Windows.Storage.Streams.IInputStream]))

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]

function AwaitOp($op, $resultType) {
  $t = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $t.GetAwaiter().GetResult()
}

function EmitJson($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 4
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

$mgr = AwaitOp ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$lastThumbKey = ''

function SelectTargetSession([string]$preferredAppId = '') {
  $sessions = @($mgr.GetSessions())
  if ($sessions.Count -eq 0) { return $null }
  if ($preferredAppId) {
    $want = $preferredAppId.Trim().ToLowerInvariant()
    foreach ($s in $sessions) {
      try {
        $sid = if ($s.SourceAppUserModelId) { [string]$s.SourceAppUserModelId } else { '' }
        if ($sid.Trim().ToLowerInvariant() -eq $want) {
          $pb = $s.GetPlaybackInfo()
          if ($pb -and [int]$pb.PlaybackStatus -eq 4) { return $s }
        }
      } catch {}
    }
    foreach ($s in $sessions) {
      try {
        $sid = if ($s.SourceAppUserModelId) { [string]$s.SourceAppUserModelId } else { '' }
        if ($sid.Trim().ToLowerInvariant() -eq $want) { return $s }
      } catch {}
    }
  }
  foreach ($s in $sessions) {
    try {
      $pb = $s.GetPlaybackInfo()
      if ($pb -and [int]$pb.PlaybackStatus -eq 4) { return $s }
    } catch {}
  }
  $cur = $null
  try { $cur = $mgr.GetCurrentSession() } catch {}
  if ($cur) { return $cur }
  return $sessions[0]
}

$script:mediaKeyReady = $false
$script:mediaKeyOnlyApps = @{}
$script:mediaKeyFailCounts = @{}
function RecordSmtcOutcome([string]$appKey, [bool]$succeeded) {
  if (-not $appKey) { return }
  if ($succeeded) {
    $script:mediaKeyFailCounts[$appKey] = 0
    return
  }
  $cnt = 0
  if ($script:mediaKeyFailCounts.ContainsKey($appKey)) { $cnt = [int]$script:mediaKeyFailCounts[$appKey] }
  $cnt += 1
  $script:mediaKeyFailCounts[$appKey] = $cnt
  if ($cnt -ge 2) { $script:mediaKeyOnlyApps[$appKey] = $true }
}
function SendMediaKey([byte]$vk) {
  if (-not $script:mediaKeyReady) {
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class VivoMediaKeySender { [DllImport("user32.dll", SetLastError = true)] private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); public static void Send(byte vk) { keybd_event(vk, 0, 0x0001, UIntPtr.Zero); keybd_event(vk, 0, 0x0003, UIntPtr.Zero); } }'
    $script:mediaKeyReady = $true
  }
  [VivoMediaKeySender]::Send($vk)
}

function WaitForPlaybackState($sess, [bool]$wantPlaying, [int]$timeoutMs = 400) {
  if ($null -eq $sess) { return $false }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
    Start-Sleep -Milliseconds 80
    try {
      $pb2 = $sess.GetPlaybackInfo()
      if ($pb2) {
        $isNowPlaying = ([int]$pb2.PlaybackStatus -eq 4)
        if ($isNowPlaying -eq $wantPlaying) { return $true }
      }
    } catch {}
  }
  return $false
}

function WaitForTrackOrPosChange($sess, [string]$beforeTitle, [double]$beforePosMs, [int]$timeoutMs = 900) {
  if ($null -eq $sess) { return $false }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
    Start-Sleep -Milliseconds 100
    try {
      $pb2 = $sess.GetPlaybackInfo()
      if ($pb2 -and [int]$pb2.PlaybackStatus -eq 2) { return $true }
      $mp2 = AwaitOp ($sess.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      $newTitle = if ($mp2 -and $mp2.Title) { [string]$mp2.Title } else { '' }
      if ($beforeTitle -and $newTitle -and $newTitle -ne $beforeTitle) { return $true }
      $tl2 = $sess.GetTimelineProperties()
      if ($tl2 -and $beforePosMs -gt 3000) {
        $posMs2 = [double]$tl2.Position.TotalMilliseconds - [double]$tl2.StartTime.TotalMilliseconds
        if ($posMs2 -lt 0) { $posMs2 = [double]$tl2.Position.TotalMilliseconds }
        if ($posMs2 -ge 0 -and $posMs2 -lt 2500) { return $true }
      }
    } catch {}
  }
  return $false
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if (-not $line) { continue }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
  } catch {
    continue
  }
  $reqId = $req.id
  $cmd = [string]$req.cmd
  if ($cmd -eq 'quit') { break }

  try {
    if ($cmd -eq 'poll') {
      $session = SelectTargetSession ''
      if ($null -eq $session) {
        $lastThumbKey = ''
        EmitJson @{ id = $reqId; ok = $true; hasTrack = $false }
        continue
      }
      $pb = $session.GetPlaybackInfo()
      $tl = $session.GetTimelineProperties()
      $mp = AwaitOp ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      $title = if ($mp -and $mp.Title) { [string]$mp.Title } else { '' }
      $artist = if ($mp -and $mp.Artist) { [string]$mp.Artist } else { '' }
      $album = if ($mp -and $mp.AlbumTitle) { [string]$mp.AlbumTitle } else { '' }
      $appId = if ($session.SourceAppUserModelId) { [string]$session.SourceAppUserModelId } else { '' }
      $statusCode = if ($pb) { [int]$pb.PlaybackStatus } else { 0 }
      $isPlaying = ($statusCode -eq 4)
      if (-not $title -and -not $artist) {
        $lastThumbKey = ''
        EmitJson @{ id = $reqId; ok = $true; hasTrack = $false; sourceAppId = $appId; playbackStatus = $statusCode }
        continue
      }

      $durMs = 0
      $posMs = 0
      if ($tl) {
        $endMs = [double]$tl.EndTime.TotalMilliseconds
        $startMs = [double]$tl.StartTime.TotalMilliseconds
        if ($endMs -gt $startMs) { $durMs = [int64][Math]::Round($endMs - $startMs) }
        elseif ($endMs -gt 0) { $durMs = [int64][Math]::Round($endMs) }
        $rawPos = [double]$tl.Position.TotalMilliseconds - $startMs
        if ($rawPos -lt 0) { $rawPos = [double]$tl.Position.TotalMilliseconds }
        if ($rawPos -lt 0) { $rawPos = 0 }
        $posMs = $rawPos
        if ($isPlaying -and $tl.LastUpdatedTime) {
          $elapsed = ([DateTimeOffset]::UtcNow - $tl.LastUpdatedTime).TotalMilliseconds
          if ($elapsed -gt 0 -and $elapsed -lt 21600000) {
            $posMs = $rawPos + $elapsed
          }
        }
        if ($durMs -gt 0 -and $posMs -gt $durMs) { $posMs = $durMs }
      }

      $ctrls = if ($pb) { $pb.Controls } else { $null }
      $canPlay = if ($ctrls) { [bool]$ctrls.IsPlayEnabled } else { $true }
      $canPause = if ($ctrls) { [bool]$ctrls.IsPauseEnabled } else { $true }
      $canNext = if ($ctrls) { [bool]$ctrls.IsNextEnabled } else { $true }
      $canPrev = if ($ctrls) { [bool]$ctrls.IsPreviousEnabled } else { $true }
      $canSeek = if ($ctrls -and $ctrls.IsPlaybackPositionEnabled) { $true } elseif ($tl -and $tl.MaxSeekTime -gt $tl.MinSeekTime) { $true } else { $false }

      $tKey = ($appId.ToLowerInvariant() + '|' + $title.ToLowerInvariant() + '|' + $artist.ToLowerInvariant())
      $forceThumb = [bool]$req.force
      $thumbB64 = ''
      if (($forceThumb -or $tKey -ne $lastThumbKey) -and $mp -and $mp.Thumbnail -and $null -ne $asStreamForRead) {
        $rtStream = $null
        $netStream = $null
        $ms = $null
        try {
          $rtStream = AwaitOp ($mp.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
          $netStream = $asStreamForRead.Invoke($null, @($rtStream))
          if ($null -ne $netStream) {
            $ms = [System.IO.MemoryStream]::new()
            $buf = [byte[]]::new(32768)
            $total = 0
            $limit = 1572864
            while ($total -lt $limit) {
              $read = $netStream.Read($buf, 0, [Math]::Min($buf.Length, $limit - $total))
              if ($read -le 0) { break }
              $ms.Write($buf, 0, $read)
              $total += $read
            }
            $bytes = $ms.ToArray()
            if ($bytes.Length -gt 16 -and $bytes.Length -le $limit) {
              $thumbB64 = [Convert]::ToBase64String($bytes)
              $lastThumbKey = $tKey
            }
          }
        } catch {} finally {
          if ($null -ne $ms) { try { $ms.Dispose() } catch {} }
          if ($null -ne $netStream) { try { $netStream.Dispose() } catch {} }
          if ($null -ne $rtStream) {
            try { [System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($rtStream) | Out-Null } catch {}
          }
        }
      }

      EmitJson @{
        id = $reqId
        ok = $true
        hasTrack = $true
        sourceAppId = $appId
        isPlaying = $isPlaying
        playbackStatus = $statusCode
        trackName = $title
        artistName = $artist
        albumName = $album
        positionMs = [int64][Math]::Round($posMs)
        durationMs = $durMs
        canPlay = $canPlay
        canPause = $canPause
        canNext = $canNext
        canPrevious = $canPrev
        canSeek = $canSeek
        thumbnailBase64 = $thumbB64
      }
      continue
    }

    if ($cmd -eq 'control') {
      $preferredAppId = if ($req.sourceAppId) { [string]$req.sourceAppId } else { '' }
      $session = SelectTargetSession $preferredAppId
      $pb = if ($session) { try { $session.GetPlaybackInfo() } catch { $null } } else { $null }
      $statusCode = if ($pb) { [int]$pb.PlaybackStatus } else { 0 }
      $appKeyRaw = if ($session -and $session.SourceAppUserModelId) { [string]$session.SourceAppUserModelId } else { $preferredAppId }
      $appKey = if ($appKeyRaw) { $appKeyRaw.Trim().ToLowerInvariant() } else { '' }
      $useMediaKeyDirect = [bool]($appKey -and $script:mediaKeyOnlyApps.ContainsKey($appKey))
      $action = [string]$req.action
      $ok = $false
      $method = 'smtc'
      if ($action -eq 'play') {
        if ($session -and -not $useMediaKeyDirect) {
          try { $ok = [bool](AwaitOp ($session.TryPlayAsync()) ([bool])) } catch { $ok = $false }
          if (-not $ok -and $statusCode -ne 4) {
            try { $ok = [bool](AwaitOp ($session.TryTogglePlayPauseAsync()) ([bool])) } catch { $ok = $false }
            if ($ok) { $method = 'smtc_toggle' }
          }
          if ($ok -and $statusCode -ne 4) {
            if (-not (WaitForPlaybackState $session $true 400)) {
              if ($appKey) { $script:mediaKeyOnlyApps[$appKey] = $true }
              $ok = $false
            }
          }
        }
        if (-not $ok -and ($null -eq $session -or $statusCode -ne 4)) {
          SendMediaKey 0xB3
          $ok = $true
          $method = 'media_key'
        }
      } elseif ($action -eq 'pause') {
        if ($session -and -not $useMediaKeyDirect) {
          try { $ok = [bool](AwaitOp ($session.TryPauseAsync()) ([bool])) } catch { $ok = $false }
          if (-not $ok -and $statusCode -eq 4) {
            try { $ok = [bool](AwaitOp ($session.TryTogglePlayPauseAsync()) ([bool])) } catch { $ok = $false }
            if ($ok) { $method = 'smtc_toggle' }
          }
          if ($ok -and $statusCode -eq 4) {
            if (-not (WaitForPlaybackState $session $false 400)) {
              if ($appKey) { $script:mediaKeyOnlyApps[$appKey] = $true }
              $ok = $false
            }
          }
        }
        if (-not $ok -and ($null -eq $session -or $statusCode -eq 4)) {
          SendMediaKey 0xB3
          $ok = $true
          $method = 'media_key'
        }
      } elseif ($action -eq 'toggle') {
        $wasPlaying = ($statusCode -eq 4)
        if ($session -and -not $useMediaKeyDirect) {
          try { $ok = [bool](AwaitOp ($session.TryTogglePlayPauseAsync()) ([bool])) } catch { $ok = $false }
          if ($ok) {
            $method = 'smtc_toggle'
          } else {
            if ($wasPlaying) {
              try { $ok = [bool](AwaitOp ($session.TryPauseAsync()) ([bool])) } catch { $ok = $false }
            } else {
              try { $ok = [bool](AwaitOp ($session.TryPlayAsync()) ([bool])) } catch { $ok = $false }
            }
          }
          if ($ok) {
            if (-not (WaitForPlaybackState $session (-not $wasPlaying) 400)) {
              if ($appKey) { $script:mediaKeyOnlyApps[$appKey] = $true }
              $ok = $false
            }
          }
        }
        if (-not $ok) {
          SendMediaKey 0xB3
          $ok = $true
          $method = 'media_key'
        }
      } elseif ($action -eq 'next') {
        if ($session -and -not $useMediaKeyDirect) {
          $beforeTitle = ''
          $beforePosMs = 0
          try {
            $mp0 = AwaitOp ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
            if ($mp0 -and $mp0.Title) { $beforeTitle = [string]$mp0.Title }
            $tl0 = $session.GetTimelineProperties()
            if ($tl0) {
              $beforePosMs = [double]$tl0.Position.TotalMilliseconds - [double]$tl0.StartTime.TotalMilliseconds
              if ($beforePosMs -lt 0) { $beforePosMs = [double]$tl0.Position.TotalMilliseconds }
            }
          } catch {}
          try { $ok = [bool](AwaitOp ($session.TrySkipNextAsync()) ([bool])) } catch { $ok = $false }
          if ($ok) {
            if (WaitForTrackOrPosChange $session $beforeTitle $beforePosMs 900) {
              RecordSmtcOutcome $appKey $true
            } else {
              RecordSmtcOutcome $appKey $false
              $ok = $false
            }
          }
        }
        if (-not $ok) {
          SendMediaKey 0xB0
          $ok = $true
          $method = 'media_key'
        }
      } elseif ($action -eq 'previous') {
        if ($session -and -not $useMediaKeyDirect) {
          $beforeTitle = ''
          $beforePosMs = 0
          try {
            $mp0 = AwaitOp ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
            if ($mp0 -and $mp0.Title) { $beforeTitle = [string]$mp0.Title }
            $tl0 = $session.GetTimelineProperties()
            if ($tl0) {
              $beforePosMs = [double]$tl0.Position.TotalMilliseconds - [double]$tl0.StartTime.TotalMilliseconds
              if ($beforePosMs -lt 0) { $beforePosMs = [double]$tl0.Position.TotalMilliseconds }
            }
          } catch {}
          try { $ok = [bool](AwaitOp ($session.TrySkipPreviousAsync()) ([bool])) } catch { $ok = $false }
          if ($ok) {
            if (WaitForTrackOrPosChange $session $beforeTitle $beforePosMs 900) {
              RecordSmtcOutcome $appKey $true
            } else {
              RecordSmtcOutcome $appKey $false
              $ok = $false
            }
          }
        }
        if (-not $ok) {
          SendMediaKey 0xB1
          $ok = $true
          $method = 'media_key'
        }
      } elseif ($action -eq 'seekTo') {
        if ($null -eq $session) {
          EmitJson @{ id = $reqId; ok = $false; method = 'smtc'; error = '当前没有可用的电脑媒体会话' }
          continue
        }
        $targetMs = [int64]$req.positionMs
        if ($targetMs -lt 0) { $targetMs = 0 }
        $tl = $session.GetTimelineProperties()
        $startTicks = if ($tl) { [int64]$tl.StartTime.Ticks } else { 0 }
        $ok = [bool](AwaitOp ($session.TryChangePlaybackPositionAsync($startTicks + ($targetMs * 10000))) ([bool]))
      } else {
        EmitJson @{ id = $reqId; ok = $false; error = ('Unsupported action: ' + $action) }
        continue
      }
      EmitJson @{ id = $reqId; ok = $ok; method = $method; error = $(if ($ok) { '' } else { '系统媒体控制未接受该操作' }) }
      continue
    }

    EmitJson @{ id = $reqId; ok = $false; error = ('Unknown cmd: ' + $cmd) }
  } catch {
    EmitJson @{ id = $reqId; ok = $false; error = [string]$_.Exception.Message }
  }
}
`;

class WindowsPcMusicProvider {
  constructor({ spawnImpl = spawn, onLog = null, requestTimeoutMs = 5000 } = {}) {
    this.spawnImpl = spawnImpl;
    this.onLog = typeof onLog === 'function' ? onLog : null;
    this.requestTimeoutMs = Math.max(800, Number(requestTimeoutMs) || 5000);
    this._proc = null;
    this._scriptPath = '';
    this._stdoutBuf = '';
    this._nextId = 1;
    this._pending = new Map();
    this._stopped = false;
    this._restartAfter = 0;
    this._consecutiveTimeouts = 0;
  }

  _cleanupScriptFile(filePath = '') {
    const target = filePath || this._scriptPath;
    if (!target) return;
    if (target === this._scriptPath) this._scriptPath = '';
    try {
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } catch (_) {}
  }

  _log(level, msg) {
    if (this.onLog) this.onLog(level, msg);
  }

  isSupported() {
    return process.platform === 'win32';
  }

  _ensureWorker() {
    if (!this.isSupported() || this._stopped) return false;
    if (this._proc && !this._proc.killed && this._proc.stdin && !this._proc.stdin.destroyed) {
      return true;
    }
    if (Date.now() < this._restartAfter) return false;

    let scriptPath = '';
    try {
      scriptPath = path.join(os.tmpdir(), `vivo-pc-music-smtc-${process.pid}-${crypto.randomBytes(4).toString('hex')}.ps1`);
      fs.writeFileSync(scriptPath, `\uFEFF${SMTC_WORKER_PS_SCRIPT}`, 'utf8');
      this._scriptPath = scriptPath;
      const child = this.spawnImpl(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
      );
      this._proc = child;
      this._stdoutBuf = '';
      if (typeof child.unref === 'function') {
        // Keep event loop unblocked when server closes
      }
      child.stdout.on('data', (chunk) => {
        if (this._proc !== child) return;
        this._stdoutBuf += chunk.toString('utf8');
        let nlIdx = this._stdoutBuf.indexOf('\n');
        while (nlIdx >= 0) {
          const line = this._stdoutBuf.slice(0, nlIdx);
          this._stdoutBuf = this._stdoutBuf.slice(nlIdx + 1);
          const msg = parsePcMusicResponseLine(line);
          if (msg && msg.id !== undefined && this._pending.has(msg.id)) {
            const p = this._pending.get(msg.id);
            this._pending.delete(msg.id);
            clearTimeout(p.timer);
            p.resolve(msg);
          }
          nlIdx = this._stdoutBuf.indexOf('\n');
        }
        if (this._stdoutBuf.length > 4 * 1024 * 1024) {
          this._stdoutBuf = '';
        }
      });
      const onDone = () => {
        this._cleanupScriptFile(scriptPath);
        if (this._proc === child) {
          this._proc = null;
          this._stdoutBuf = '';
          if (!this._stopped) this._restartAfter = Date.now() + 10000;
          this._rejectAllPending('电脑媒体监听进程已退出');
        }
      };
      child.on('exit', onDone);
      child.on('close', onDone);
      child.on('error', (err) => {
        this._log('warn', `电脑媒体监听启动失败: ${err && err.message ? err.message : err}`);
        onDone();
      });
      return true;
    } catch (err) {
      this._cleanupScriptFile(scriptPath);
      this._restartAfter = Date.now() + 10000;
      this._log('warn', `无法启动电脑媒体监听: ${err && err.message ? err.message : err}`);
      return false;
    }
  }

  _rejectAllPending(reason) {
    for (const [id, p] of this._pending.entries()) {
      this._pending.delete(id);
      clearTimeout(p.timer);
      p.resolve({ id, ok: false, error: reason });
    }
  }

  _restartWorker() {
    const child = this._proc;
    const scriptPath = this._scriptPath;
    this._proc = null;
    this._stdoutBuf = '';
    this._consecutiveTimeouts = 0;
    this._restartAfter = 0;
    this._rejectAllPending('电脑媒体监听超时，正在重启');
    if (child) {
      try { if (!child.killed) child.kill(); } catch (_) {}
    }
    this._cleanupScriptFile(scriptPath);
  }

  _send(payload) {
    if (!this._ensureWorker()) {
      return Promise.resolve({ ok: false, hasTrack: false, error: '电脑媒体监听不可用' });
    }
    const id = this._nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this._pending.has(id)) {
          this._pending.delete(id);
          this._consecutiveTimeouts = (this._consecutiveTimeouts || 0) + 1;
          resolve({ id, ok: false, hasTrack: false, error: '读取电脑媒体状态超时' });
          if (this._consecutiveTimeouts >= 2 && !this._stopped) {
            this._restartWorker();
          }
        }
      }, this.requestTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this._pending.set(id, {
        resolve: (msg) => {
          this._consecutiveTimeouts = 0;
          resolve(msg);
        },
        timer,
      });
      try {
        this._proc.stdin.write(`${JSON.stringify({ ...payload, id })}\n`, 'utf8');
      } catch (err) {
        this._pending.delete(id);
        clearTimeout(timer);
        resolve({ id, ok: false, hasTrack: false, error: err && err.message ? err.message : '写入命令失败' });
      }
    });
  }

  poll({ force = false } = {}) {
    return this._send({ cmd: 'poll', force: Boolean(force) });
  }

  control(action, payload = {}) {
    const act = String(action || '').trim();
    const extra = {};
    if (act === 'seekTo') {
      extra.positionMs = Math.max(0, Math.round(Number(payload && payload.positionMs) || 0));
    }
    const sourceAppId = String((payload && payload.sourceAppId) || '').trim();
    if (sourceAppId) {
      extra.sourceAppId = sourceAppId;
    }
    return this._send({ cmd: 'control', action: act, ...extra });
  }

  stop() {
    this._stopped = true;
    this._rejectAllPending('电脑媒体监听已停止');
    const child = this._proc;
    const scriptPath = this._scriptPath;
    this._proc = null;
    if (!child) {
      this._cleanupScriptFile(scriptPath);
      return;
    }
    try {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write('{"cmd":"quit"}\n', 'utf8');
        child.stdin.end();
      }
    } catch (_) {}
    const killTimer = setTimeout(() => {
      try {
        if (!child.killed) child.kill();
      } catch (_) {}
      this._cleanupScriptFile(scriptPath);
    }, 500);
    if (typeof killTimer.unref === 'function') killTimer.unref();
  }
}

const _neteaseHistoryCache = {
  path: '',
  mtimeMs: 0,
  entries: [],
};

function _readNeteaseHistoryEntries(historyPath) {
  try {
    const st = fs.statSync(historyPath);
    if (
      _neteaseHistoryCache.path === historyPath
      && _neteaseHistoryCache.mtimeMs === st.mtimeMs
      && _neteaseHistoryCache.entries.length > 0
    ) {
      return _neteaseHistoryCache.entries;
    }
    if (st.size > 10 * 1024 * 1024) return [];
    const raw = fs.readFileSync(historyPath, 'utf8');
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const entries = [];
    const limit = Math.min(30, arr.length);
    for (let i = 0; i < limit; i += 1) {
      const item = arr[i];
      const track = item && item.track && typeof item.track === 'object' ? item.track : item;
      if (!track || !track.id || !track.name) continue;
      const idStr = String(track.id).trim();
      if (!/^\d+$/.test(idStr)) continue;
      const artists = Array.isArray(track.artists || track.ar)
        ? (track.artists || track.ar).map((a) => String((a && a.name) || '').trim()).filter(Boolean)
        : [];
      const album = track.album || track.al || {};
      entries.push({
        id: idStr,
        name: String(track.name).trim(),
        artists,
        albumName: String(album.name || '').trim(),
        durationMs: Math.round(Number(track.duration || track.dt || 0)),
      });
    }
    _neteaseHistoryCache.path = historyPath;
    _neteaseHistoryCache.mtimeMs = st.mtimeMs;
    _neteaseHistoryCache.entries = entries;
    return entries;
  } catch (_) {
    return [];
  }
}

function normalizeTrackMatchText(str) {
  return String(str || '')
    .replace(/\u3000/g, ' ')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/[【「《]/g, '(')
    .replace(/[】」》]/g, ')')
    .replace(/\s+/g, ' ')
    .replace(/\s*([()\[\]])\s*/g, '$1')
    .trim()
    .toLowerCase();
}

function stripTrackBrackets(normStr) {
  return String(normStr || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitArtistTokens(str) {
  const norm = normalizeTrackMatchText(str);
  if (!norm) return [];
  const parts = norm.split(/\s*(?:\/|、|,|&|;|feat\.?|ft\.?|×)\s*/i);
  const out = [];
  for (const p of parts) {
    const t = p.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

function scoreTrackCandidate({
  targetTitle = '',
  targetArtist = '',
  targetAlbum = '',
  targetDurationMs = 0,
  candTitle = '',
  candArtist = '',
  candAlbum = '',
  candDurationMs = 0,
} = {}) {
  const tNorm = normalizeTrackMatchText(targetTitle);
  const tCore = stripTrackBrackets(tNorm);
  const cNorm = normalizeTrackMatchText(candTitle);
  const cCore = stripTrackBrackets(cNorm);
  if (!tNorm || !cNorm) return -100;

  let score = 0;
  // Title score
  if (cNorm === tNorm) {
    score += 14;
  } else if (tCore && cCore && cCore === tCore) {
    score += 10;
  } else if (tCore && cCore && (cCore.includes(tCore) || tCore.includes(cCore))) {
    const ratio = Math.min(tCore.length, cCore.length) / Math.max(tCore.length, cCore.length);
    if (ratio >= 0.45) {
      score += 5;
      if (cCore.length > tCore.length && cCore.startsWith(tCore)) {
        const tail = cCore.slice(tCore.length).trim();
        if (tail) score -= 4;
      }
    } else {
      score -= 20;
    }
  } else {
    score -= 20;
  }

  // Artist score
  const qArtists = splitArtistTokens(targetArtist);
  const cArtists = splitArtistTokens(candArtist);
  if (qArtists.length > 0 && cArtists.length > 0) {
    const tokenMatches = (qa) => cArtists.some((ca) => (
      ca === qa || (Math.min(ca.length, qa.length) >= 2 && (ca.includes(qa) || qa.includes(ca)))
    ));
    let matched = 0;
    for (const qa of qArtists) {
      if (tokenMatches(qa)) matched += 1;
    }
    const primaryMatches = tokenMatches(qArtists[0]);
    if (matched === qArtists.length) score += 10;
    else if (primaryMatches) score += 7;
    else if (matched > 0) score += 5;
    else score -= 10;
  }

  // Album score
  const aTarget = normalizeTrackMatchText(targetAlbum);
  const aCand = normalizeTrackMatchText(candAlbum);
  if (aTarget && aCand) {
    if (aCand === aTarget) score += 5;
    else if (aCand.includes(aTarget) || aTarget.includes(aCand)) score += 3;
  }

  // Duration score
  const tDur = Number(targetDurationMs) || 0;
  const cDur = Number(candDurationMs) || 0;
  if (tDur > 0 && cDur > 0) {
    const diff = Math.abs(cDur - tDur);
    if (diff <= 3000) score += 6;
    else if (diff <= 8000) score += 3;
    else if (diff > 45000) score -= 12;
    else if (diff > 20000) score -= 6;
  }

  // Version / year mismatch penalties
  const instRe = /(伴奏|instrumental|\binst\.?\b|karaoke|off\s*vocal)/i;
  const altVerRe = /(\blive\b|现场|remix|\bdj\b|翻唱|\bcover\b|sped\s*up|slowed|加速|变速|纯音乐)/i;
  const yearRe = /(?:^|\D)((?:19|20)\d{2})(?:\D|$)/g;
  if (instRe.test(cNorm) && !instRe.test(tNorm)) score -= 12;
  if (altVerRe.test(cNorm) && !altVerRe.test(tNorm)) score -= 8;
  const qYears = new Set(Array.from(tNorm.matchAll(yearRe)).map((m) => m[1]));
  for (const ym of cNorm.matchAll(yearRe)) {
    if (!qYears.has(ym[1])) {
      score -= 8;
      break;
    }
  }

  return score;
}

/**
 * Resolve the currently playing NetEase Cloud Music track against its local PC webdata cache
 * (`%LOCALAPPDATA%\NetEase\CloudMusic\webdata\file\history` and `webdata\lyric\<id>`).
 */
function lookupLocalNeteaseTrack({
  trackName = '',
  artistName = '',
  durationMs = 0,
  localAppData = process.env.LOCALAPPDATA || '',
} = {}) {
  const title = String(trackName || '').trim();
  if (!title || !localAppData) return null;
  const webdataDir = path.join(localAppData, 'NetEase', 'CloudMusic', 'webdata');
  const historyPath = path.join(webdataDir, 'file', 'history');
  const entries = _readNeteaseHistoryEntries(historyPath);
  if (!entries.length) return null;

  const targetDur = Number(durationMs) || 0;
  let best = null;
  let bestScore = -100;
  for (const e of entries) {
    const score = scoreTrackCandidate({
      targetTitle: title,
      targetArtist: artistName,
      targetDurationMs: targetDur,
      candTitle: e.name,
      candArtist: e.artists.join(' / '),
      candAlbum: e.albumName,
      candDurationMs: e.durationMs,
    });
    if (score > bestScore) {
      bestScore = score;
      best = e;
    }
  }
  if (!best || bestScore < 10) return null;

  let mainLrc = '';
  let transLrc = '';
  let yrcLrc = '';
  let ytransLrc = '';
  if (/^\d+$/.test(String(best.id))) {
    const lyricPath = path.join(webdataDir, 'lyric', String(best.id));
    try {
      if (fs.existsSync(lyricPath) && fs.statSync(lyricPath).size <= 2 * 1024 * 1024) {
        const lyrJson = JSON.parse(fs.readFileSync(lyricPath, 'utf8'));
        mainLrc = String((lyrJson && lyrJson.lrc && lyrJson.lrc.lyric) || '').trim();
        transLrc = String((lyrJson && lyrJson.tlyric && lyrJson.tlyric.lyric) || '').trim();
        yrcLrc = String((lyrJson && lyrJson.yrc && lyrJson.yrc.lyric) || '').trim();
        ytransLrc = String((lyrJson && lyrJson.ytlrc && lyrJson.ytlrc.lyric) || '').trim();
      }
    } catch (_) {}
  }

  return {
    songId: best.id,
    albumName: best.albumName,
    durationMs: best.durationMs,
    mainLrc,
    transLrc,
    yrcLrc,
    ytransLrc,
    localLyricHit: Boolean(yrcLrc || mainLrc),
  };
}

module.exports = {
  PC_LOCAL_SERIAL,
  PC_MUSIC_APP_NAMES,
  resolvePcAppDisplayName,
  parsePcMusicResponseLine,
  normalizeTrackMatchText,
  stripTrackBrackets,
  splitArtistTokens,
  scoreTrackCandidate,
  lookupLocalNeteaseTrack,
  WindowsPcMusicProvider,
};
