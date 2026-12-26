'use strict';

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
$null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]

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

function SelectTargetSession() {
  $sessions = @($mgr.GetSessions())
  if ($sessions.Count -eq 0) { return $null }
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
    $session = SelectTargetSession
    if ($cmd -eq 'poll') {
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
      $canSeek = if ($ctrls) { [bool]$ctrls.IsPlaybackPositionEnabled } else { $false }

      $tKey = ($appId.ToLowerInvariant() + '|' + $title.ToLowerInvariant() + '|' + $artist.ToLowerInvariant())
      $forceThumb = [bool]$req.force
      $thumbB64 = ''
      if (($forceThumb -or $tKey -ne $lastThumbKey) -and $mp -and $mp.Thumbnail) {
        try {
          $stream = AwaitOp ($mp.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
          $sz = [uint64]$stream.Size
          if ($sz -gt 16 -and $sz -le 1572864) {
            $reader = [Windows.Storage.Streams.DataReader]::new($stream.GetInputStreamAt(0))
            $loaded = AwaitOp ($reader.LoadAsync([uint32]$sz)) ([uint32])
            if ($loaded -gt 0) {
              $bytes = [byte[]]::new($loaded)
              $reader.ReadBytes($bytes)
              $thumbB64 = [Convert]::ToBase64String($bytes)
              $lastThumbKey = $tKey
            }
            $reader.Dispose()
          }
          $stream.Dispose()
        } catch {}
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
      if ($null -eq $session) {
        EmitJson @{ id = $reqId; ok = $false; error = '当前没有可用的电脑媒体会话' }
        continue
      }
      $action = [string]$req.action
      $ok = $false
      if ($action -eq 'play') {
        $ok = [bool](AwaitOp ($session.TryPlayAsync()) ([bool]))
      } elseif ($action -eq 'pause') {
        $ok = [bool](AwaitOp ($session.TryPauseAsync()) ([bool]))
      } elseif ($action -eq 'next') {
        $ok = [bool](AwaitOp ($session.TrySkipNextAsync()) ([bool]))
      } elseif ($action -eq 'previous') {
        $ok = [bool](AwaitOp ($session.TrySkipPreviousAsync()) ([bool]))
      } elseif ($action -eq 'seekTo') {
        $targetMs = [int64]$req.positionMs
        if ($targetMs -lt 0) { $targetMs = 0 }
        $tl = $session.GetTimelineProperties()
        $startTicks = if ($tl) { [int64]$tl.StartTime.Ticks } else { 0 }
        $ok = [bool](AwaitOp ($session.TryChangePlaybackPositionAsync($startTicks + ($targetMs * 10000))) ([bool]))
      } else {
        EmitJson @{ id = $reqId; ok = $false; error = ('Unsupported action: ' + $action) }
        continue
      }
      EmitJson @{ id = $reqId; ok = $ok; error = $(if ($ok) { '' } else { '系统媒体控制未接受该操作' }) }
      continue
    }

    EmitJson @{ id = $reqId; ok = $false; error = ('Unknown cmd: ' + $cmd) }
  } catch {
    EmitJson @{ id = $reqId; ok = $false; error = [string]$_.Exception.Message }
  }
}
`;

const ENCODED_SMTC_WORKER = Buffer.from(SMTC_WORKER_PS_SCRIPT, 'utf16le').toString('base64');

class WindowsPcMusicProvider {
  constructor({ spawnImpl = spawn, onLog = null, requestTimeoutMs = 3500 } = {}) {
    this.spawnImpl = spawnImpl;
    this.onLog = typeof onLog === 'function' ? onLog : null;
    this.requestTimeoutMs = Math.max(800, Number(requestTimeoutMs) || 3500);
    this._proc = null;
    this._stdoutBuf = '';
    this._nextId = 1;
    this._pending = new Map();
    this._stopped = false;
    this._restartAfter = 0;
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

    try {
      const child = this.spawnImpl(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ENCODED_SMTC_WORKER],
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

  _send(payload) {
    if (!this._ensureWorker()) {
      return Promise.resolve({ ok: false, hasTrack: false, error: '电脑媒体监听不可用' });
    }
    const id = this._nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this._pending.has(id)) {
          this._pending.delete(id);
          resolve({ id, ok: false, hasTrack: false, error: '读取电脑媒体状态超时' });
        }
      }, this.requestTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this._pending.set(id, { resolve, timer });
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
    const extra = act === 'seekTo' ? { positionMs: Math.max(0, Math.round(Number(payload && payload.positionMs) || 0)) } : {};
    return this._send({ cmd: 'control', action: act, ...extra });
  }

  stop() {
    this._stopped = true;
    this._rejectAllPending('电脑媒体监听已停止');
    const child = this._proc;
    this._proc = null;
    if (!child) return;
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
    }, 500);
    if (typeof killTimer.unref === 'function') killTimer.unref();
  }
}

module.exports = {
  PC_LOCAL_SERIAL,
  PC_MUSIC_APP_NAMES,
  resolvePcAppDisplayName,
  parsePcMusicResponseLine,
  WindowsPcMusicProvider,
};
