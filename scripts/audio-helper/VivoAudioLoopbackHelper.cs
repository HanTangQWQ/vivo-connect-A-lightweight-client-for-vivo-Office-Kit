using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace VivoAudioLoopbackHelper
{
    internal static class Native
    {
        public const string VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK = "VAD\\Process_Loopback";
        public const ushort VT_BLOB = 65;
        public const uint CLSCTX_ALL = 23;
        public const int AUDCLNT_SHAREMODE_SHARED = 0;
        public const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
        public const uint AUDCLNT_STREAMFLAGS_EVENTCALLBACK = 0x00040000;
        public const uint AUDCLNT_STREAMFLAGS_NOPERSIST = 0x00080000;
        public const uint AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
        public const uint AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000;
        public const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
        public const int AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK = 1;
        public const int PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE = 0;
        public const ushort WAVE_FORMAT_PCM = 1;
        public const ushort WAVE_FORMAT_IEEE_FLOAT = 3;
        public const ushort WAVE_FORMAT_EXTENSIBLE = 0xFFFE;
        public const uint WAIT_OBJECT_0 = 0;
        public const uint INFINITE = 0xFFFFFFFF;

        public static readonly Guid CLSID_MMDeviceEnumerator = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E");
        public static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
        public static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
        public static readonly Guid IID_IAudioSessionManager2 = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
        public static readonly Guid KSDATAFORMAT_SUBTYPE_IEEE_FLOAT = new Guid("00000003-0000-0010-8000-00AA00389B71");

        [DllImport("mmdevapi.dll", ExactSpelling = true, PreserveSig = true)]
        public static extern int ActivateAudioInterfaceAsync(
            [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
            [In] ref Guid riid,
            [In] ref PropVariantBlob activationParams,
            [MarshalAs(UnmanagedType.Interface)] IActivateAudioInterfaceCompletionHandler completionHandler,
            out IActivateAudioInterfaceAsyncOperation activationOperation);

        [DllImport("ntdll.dll", SetLastError = false)]
        public static extern int RtlGetVersion(ref OSVERSIONINFOEXW versionInfo);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr CreateEvent(IntPtr lpEventAttributes, bool bManualReset, bool bInitialState, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetEvent(IntPtr hEvent);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr hObject);

        [DllImport("ole32.dll")]
        public static extern void CoTaskMemFree(IntPtr pv);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct OSVERSIONINFOEXW
        {
            public int dwOSVersionInfoSize;
            public int dwMajorVersion;
            public int dwMinorVersion;
            public int dwBuildNumber;
            public int dwPlatformId;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
            public string szCSDVersion;
            public ushort wServicePackMajor;
            public ushort wServicePackMinor;
            public ushort wSuiteMask;
            public byte wProductType;
            public byte wReserved;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct AudioClientProcessLoopbackParams
        {
            public uint TargetProcessId;
            public int ProcessLoopbackMode;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct AudioClientActivationParams
        {
            public int ActivationType;
            public AudioClientProcessLoopbackParams ProcessLoopbackParams;
        }

        [StructLayout(LayoutKind.Explicit, Size = 24)]
        public struct PropVariantBlob
        {
            [FieldOffset(0)]
            public ushort vt;
            [FieldOffset(8)]
            public uint cbSize;
            [FieldOffset(16)]
            public IntPtr pBlobData;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 2)]
        public struct WaveFormatEx
        {
            public ushort wFormatTag;
            public ushort nChannels;
            public uint nSamplesPerSec;
            public uint nAvgBytesPerSec;
            public ushort nBlockAlign;
            public ushort wBitsPerSample;
            public ushort cbSize;
        }

        [ComImport]
        [Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAgileObject
        {
        }

        [ComImport]
        [Guid("41D949AB-9862-444A-80F6-C261334DA5EB")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IActivateAudioInterfaceCompletionHandler
        {
            [PreserveSig]
            int ActivateCompleted([MarshalAs(UnmanagedType.Interface)] IActivateAudioInterfaceAsyncOperation activateOperation);
        }

        [ComImport]
        [Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IActivateAudioInterfaceAsyncOperation
        {
            [PreserveSig]
            int GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
        }

        [ComImport]
        [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IMMDeviceEnumerator
        {
            [PreserveSig]
            int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
            [PreserveSig]
            int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
            [PreserveSig]
            int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
            [PreserveSig]
            int RegisterEndpointNotificationCallback(IntPtr pClient);
            [PreserveSig]
            int UnregisterEndpointNotificationCallback(IntPtr pClient);
        }

        [ComImport]
        [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IMMDevice
        {
            [PreserveSig]
            int Activate([In] ref Guid iid, uint dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
            [PreserveSig]
            int OpenPropertyStore(uint stgmAccess, out IntPtr ppProperties);
            [PreserveSig]
            int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
            [PreserveSig]
            int GetState(out uint pdwState);
        }

        [ComImport]
        [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAudioSessionManager2
        {
            [PreserveSig]
            int GetAudioSessionControl(IntPtr AudioSessionGuid, uint StreamFlags, out IntPtr SessionControl);
            [PreserveSig]
            int GetSimpleAudioVolume(IntPtr AudioSessionGuid, uint StreamFlags, out IntPtr AudioVolume);
            [PreserveSig]
            int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
        }

        [ComImport]
        [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAudioSessionEnumerator
        {
            [PreserveSig]
            int GetCount(out int SessionCount);
            [PreserveSig]
            int GetSession(int SessionCount, [MarshalAs(UnmanagedType.Interface)] out IAudioSessionControl Session);
        }

        [ComImport]
        [Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAudioSessionControl
        {
            [PreserveSig]
            int GetState(out int pRetVal);
            [PreserveSig]
            int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig]
            int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, IntPtr EventContext);
            [PreserveSig]
            int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig]
            int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, IntPtr EventContext);
            [PreserveSig]
            int GetGroupingParam(out Guid pRetVal);
            [PreserveSig]
            int SetGroupingParam(ref Guid Override, IntPtr EventContext);
            [PreserveSig]
            int RegisterAudioSessionNotification(IntPtr NewNotifications);
            [PreserveSig]
            int UnregisterAudioSessionNotification(IntPtr NewNotifications);
        }

        [ComImport]
        [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAudioSessionControl2
        {
            // IAudioSessionControl base (9 methods)
            [PreserveSig]
            int GetState(out int pRetVal);
            [PreserveSig]
            int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig]
            int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, IntPtr EventContext);
            [PreserveSig]
            int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig]
            int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, IntPtr EventContext);
            [PreserveSig]
            int GetGroupingParam(out Guid pRetVal);
            [PreserveSig]
            int SetGroupingParam(ref Guid Override, IntPtr EventContext);
            [PreserveSig]
            int RegisterAudioSessionNotification(IntPtr NewNotifications);
            [PreserveSig]
            int UnregisterAudioSessionNotification(IntPtr NewNotifications);
            // IAudioSessionControl2 methods
            [PreserveSig]
            int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig]
            int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig]
            int GetProcessId(out uint pRetVal);
            [PreserveSig]
            int IsSystemSoundsSession();
            [PreserveSig]
            int SetDuckingPreference(bool optOut);
        }

        [ComImport]
        [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface ISimpleAudioVolume
        {
            [PreserveSig]
            int SetMasterVolume(float fLevel, IntPtr EventContext);
            [PreserveSig]
            int GetMasterVolume(out float pfLevel);
            [PreserveSig]
            int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, IntPtr EventContext);
            [PreserveSig]
            int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
        }

        [ComImport]
        [Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAudioClient
        {
            [PreserveSig]
            int Initialize(int ShareMode, uint StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
            [PreserveSig]
            int GetBufferSize(out uint pNumBufferFrames);
            [PreserveSig]
            int GetStreamLatency(out long phnsLatency);
            [PreserveSig]
            int GetCurrentPadding(out uint pNumPaddingFrames);
            [PreserveSig]
            int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
            [PreserveSig]
            int GetMixFormat(out IntPtr ppDeviceFormat);
            [PreserveSig]
            int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
            [PreserveSig]
            int Start();
            [PreserveSig]
            int Stop();
            [PreserveSig]
            int Reset();
            [PreserveSig]
            int SetEventHandle(IntPtr eventHandle);
            [PreserveSig]
            int GetService([In] ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        }

        [ComImport]
        [Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IAudioCaptureClient
        {
            [PreserveSig]
            int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
            [PreserveSig]
            int ReleaseBuffer(uint NumFramesRead);
            [PreserveSig]
            int GetNextPacketSize(out uint pNumFramesInNextPacket);
        }
    }

    internal sealed class ActivationCompletionHandler : Native.IActivateAudioInterfaceCompletionHandler, Native.IAgileObject
    {
        public readonly ManualResetEventSlim Done = new ManualResetEventSlim(false);
        public int Hr = -1;
        public object ActivatedObject;

        public int ActivateCompleted(Native.IActivateAudioInterfaceAsyncOperation activateOperation)
        {
            try
            {
                object obj;
                int hr;
                int opHr = activateOperation.GetActivateResult(out hr, out obj);
                if (opHr != 0)
                {
                    Hr = opHr;
                }
                else
                {
                    Hr = hr;
                    ActivatedObject = obj;
                }
            }
            catch (Exception ex)
            {
                Hr = ex.HResult;
            }
            finally
            {
                Done.Set();
            }
            return 0;
        }
    }

    internal sealed class SessionItem
    {
        public uint Pid;
        public string ProcessName;
        public string DisplayName;
        public string WindowTitle;
        public bool Active;
        public bool Muted;
    }

    internal static class Program
    {
        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);
        private static readonly object _wakeLock = new object();
        private static readonly Stream _stderrStream = Console.OpenStandardError();
        private static volatile bool _stopRequested = false;
        private static CancellationTokenSource _stopCts = null;
        private static IntPtr _wakeEvent = IntPtr.Zero;

        private static readonly KeyValuePair<string, string>[] FriendlyNames = new KeyValuePair<string, string>[]
        {
            new KeyValuePair<string, string>("cloudmusic", "网易云音乐"),
            new KeyValuePair<string, string>("qqmusic", "QQ 音乐"),
            new KeyValuePair<string, string>("kugou", "酷狗音乐"),
            new KeyValuePair<string, string>("kwmusic", "酷我音乐"),
            new KeyValuePair<string, string>("spotify", "Spotify"),
            new KeyValuePair<string, string>("applemusic", "Apple Music"),
            new KeyValuePair<string, string>("itunes", "Apple Music"),
            new KeyValuePair<string, string>("yesplaymusic", "YesPlayMusic"),
            new KeyValuePair<string, string>("lx-music", "落雪音乐"),
            new KeyValuePair<string, string>("qishui", "汽水音乐"),
            new KeyValuePair<string, string>("sodamusic", "汽水音乐"),
            new KeyValuePair<string, string>("potplayer", "PotPlayer"),
            new KeyValuePair<string, string>("foobar2000", "foobar2000"),
            new KeyValuePair<string, string>("musicbee", "MusicBee"),
            new KeyValuePair<string, string>("aimp", "AIMP"),
            new KeyValuePair<string, string>("bilibili", "哔哩哔哩"),
            new KeyValuePair<string, string>("msedge", "Edge 浏览器"),
            new KeyValuePair<string, string>("chrome", "Chrome 浏览器"),
            new KeyValuePair<string, string>("firefox", "Firefox 浏览器"),
            new KeyValuePair<string, string>("vlc", "VLC 播放器"),
            new KeyValuePair<string, string>("douyin", "抖音"),
            new KeyValuePair<string, string>("weixin", "微信"),
            new KeyValuePair<string, string>("wechat", "微信"),
            new KeyValuePair<string, string>("qq", "QQ"),
            new KeyValuePair<string, string>("steam", "Steam"),
        };

        private static int GetOsBuild()
        {
            try
            {
                Native.OSVERSIONINFOEXW info = new Native.OSVERSIONINFOEXW();
                info.dwOSVersionInfoSize = Marshal.SizeOf(typeof(Native.OSVERSIONINFOEXW));
                if (Native.RtlGetVersion(ref info) == 0)
                {
                    return info.dwBuildNumber;
                }
            }
            catch { }
            return Environment.OSVersion.Version.Build;
        }

        private static string JsonEsc(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            StringBuilder sb = new StringBuilder(s.Length + 8);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        private static string ResolveFriendlyName(string procName, string windowTitle)
        {
            string low = (procName ?? "").ToLowerInvariant();
            for (int i = 0; i < FriendlyNames.Length; i++)
            {
                if (low.Contains(FriendlyNames[i].Key))
                {
                    return FriendlyNames[i].Value;
                }
            }
            if (!string.IsNullOrWhiteSpace(procName)) return procName;
            if (!string.IsNullOrWhiteSpace(windowTitle)) return windowTitle;
            return "未知应用";
        }

        private static void EmitStderrJson(string json)
        {
            try
            {
                byte[] bytes = Utf8NoBom.GetBytes(json + "\n");
                lock (_stderrStream)
                {
                    _stderrStream.Write(bytes, 0, bytes.Length);
                    _stderrStream.Flush();
                }
            }
            catch { }
        }

        private static int ListSessions()
        {
            int osBuild = GetOsBuild();
            bool plSupported = osBuild >= 20348;
            Dictionary<uint, SessionItem> byPid = new Dictionary<uint, SessionItem>();
            uint selfPid = (uint)Process.GetCurrentProcess().Id;

            try
            {
                Type enumType = Type.GetTypeFromCLSID(Native.CLSID_MMDeviceEnumerator);
                Native.IMMDeviceEnumerator enumerator = (Native.IMMDeviceEnumerator)Activator.CreateInstance(enumType);
                Native.IMMDevice device;
                int hr = enumerator.GetDefaultAudioEndpoint(0, 0, out device);
                if (hr != 0 || device == null)
                {
                    throw new COMException("无法获取默认音频输出设备", hr);
                }
                Guid iidMgr = Native.IID_IAudioSessionManager2;
                object mgrObj;
                hr = device.Activate(ref iidMgr, Native.CLSCTX_ALL, IntPtr.Zero, out mgrObj);
                if (hr != 0 || mgrObj == null)
                {
                    throw new COMException("无法获取音频会话管理器", hr);
                }
                Native.IAudioSessionManager2 mgr = (Native.IAudioSessionManager2)mgrObj;
                Native.IAudioSessionEnumerator sessEnum;
                hr = mgr.GetSessionEnumerator(out sessEnum);
                if (hr != 0 || sessEnum == null)
                {
                    throw new COMException("无法枚举音频会话", hr);
                }

                int count;
                sessEnum.GetCount(out count);
                for (int i = 0; i < count; i++)
                {
                    try
                    {
                        Native.IAudioSessionControl ctrl;
                        if (sessEnum.GetSession(i, out ctrl) != 0 || ctrl == null) continue;
                        int state;
                        ctrl.GetState(out state);
                        if (state == 2) continue; // Expired

                        Native.IAudioSessionControl2 ctrl2 = ctrl as Native.IAudioSessionControl2;
                        if (ctrl2 == null) continue;
                        uint pid;
                        if (ctrl2.GetProcessId(out pid) != 0 || pid == 0 || pid == selfPid) continue;

                        bool muted = false;
                        try
                        {
                            Native.ISimpleAudioVolume vol = ctrl as Native.ISimpleAudioVolume;
                            if (vol != null) vol.GetMute(out muted);
                        }
                        catch { }

                        bool active = state == 1;
                        SessionItem existing;
                        if (byPid.TryGetValue(pid, out existing))
                        {
                            if (active) existing.Active = true;
                            if (!muted) existing.Muted = false;
                            continue;
                        }

                        string procName = "";
                        string winTitle = "";
                        try
                        {
                            using (Process p = Process.GetProcessById((int)pid))
                            {
                                procName = p.ProcessName + ".exe";
                                winTitle = p.MainWindowTitle ?? "";
                            }
                        }
                        catch { continue; }

                        byPid[pid] = new SessionItem
                        {
                            Pid = pid,
                            ProcessName = procName,
                            DisplayName = ResolveFriendlyName(procName, winTitle),
                            WindowTitle = winTitle.Length > 80 ? winTitle.Substring(0, 80) : winTitle,
                            Active = active,
                            Muted = muted,
                        };
                    }
                    catch { }
                }

                List<SessionItem> list = new List<SessionItem>(byPid.Values);
                list.Sort((a, b) =>
                {
                    if (a.Active != b.Active) return a.Active ? -1 : 1;
                    return string.Compare(a.DisplayName, b.DisplayName, StringComparison.CurrentCultureIgnoreCase);
                });

                StringBuilder sb = new StringBuilder();
                sb.Append("{\"ok\":true,\"processLoopbackSupported\":").Append(plSupported ? "true" : "false")
                  .Append(",\"osBuild\":").Append(osBuild)
                  .Append(",\"sessions\":[");
                for (int i = 0; i < list.Count; i++)
                {
                    SessionItem it = list[i];
                    if (i > 0) sb.Append(',');
                    sb.Append("{\"pid\":").Append(it.Pid)
                      .Append(",\"processName\":\"").Append(JsonEsc(it.ProcessName))
                      .Append("\",\"displayName\":\"").Append(JsonEsc(it.DisplayName))
                      .Append("\",\"windowTitle\":\"").Append(JsonEsc(it.WindowTitle))
                      .Append("\",\"active\":").Append(it.Active ? "true" : "false")
                      .Append(",\"muted\":").Append(it.Muted ? "true" : "false")
                      .Append('}');
                }
                sb.Append("]}");
                byte[] outBytes = Utf8NoBom.GetBytes(sb.ToString() + "\n");
                Stream stdout = Console.OpenStandardOutput();
                stdout.Write(outBytes, 0, outBytes.Length);
                stdout.Flush();
                return 0;
            }
            catch (Exception ex)
            {
                string errJson = "{\"ok\":false,\"processLoopbackSupported\":" + (plSupported ? "true" : "false")
                    + ",\"osBuild\":" + osBuild
                    + ",\"error\":\"" + JsonEsc(ex.Message) + "\",\"sessions\":[]}\n";
                byte[] outBytes = Utf8NoBom.GetBytes(errJson);
                Stream stdout = Console.OpenStandardOutput();
                stdout.Write(outBytes, 0, outBytes.Length);
                stdout.Flush();
                return 1;
            }
        }

        private static void StartStdinWatcher()
        {
            Thread t = new Thread(() =>
            {
                try
                {
                    while (true)
                    {
                        string line = Console.ReadLine();
                        if (line == null) break;
                        if (line.Trim().Equals("stop", StringComparison.OrdinalIgnoreCase)) break;
                    }
                }
                catch { }
                _stopRequested = true;
                CancellationTokenSource cts = _stopCts;
                if (cts != null)
                {
                    try { cts.Cancel(); } catch { }
                }
                lock (_wakeLock)
                {
                    IntPtr ev = _wakeEvent;
                    if (ev != IntPtr.Zero)
                    {
                        try { Native.SetEvent(ev); } catch { }
                    }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private static unsafe Native.IAudioClient ActivateProcessLoopbackClient(uint targetPid)
        {
            Native.AudioClientActivationParams actParams = new Native.AudioClientActivationParams
            {
                ActivationType = Native.AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
                ProcessLoopbackParams = new Native.AudioClientProcessLoopbackParams
                {
                    TargetProcessId = targetPid,
                    ProcessLoopbackMode = Native.PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
                }
            };

            int size = Marshal.SizeOf(typeof(Native.AudioClientActivationParams));
            IntPtr pParams = Marshal.AllocCoTaskMem(size);
            try
            {
                Marshal.StructureToPtr(actParams, pParams, false);
                Native.PropVariantBlob propVar = new Native.PropVariantBlob
                {
                    vt = Native.VT_BLOB,
                    cbSize = (uint)size,
                    pBlobData = pParams,
                };
                Guid iidAudioClient = Native.IID_IAudioClient;
                ActivationCompletionHandler handler = new ActivationCompletionHandler();
                Native.IActivateAudioInterfaceAsyncOperation asyncOp;
                int hr = Native.ActivateAudioInterfaceAsync(
                    Native.VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
                    ref iidAudioClient,
                    ref propVar,
                    handler,
                    out asyncOp);
                if (hr != 0)
                {
                    throw new COMException("ActivateAudioInterfaceAsync 失败 (0x" + hr.ToString("X8") + ")", hr);
                }
                CancellationTokenSource cts = _stopCts;
                bool signaled;
                try
                {
                    signaled = cts != null ? handler.Done.Wait(5000, cts.Token) : handler.Done.Wait(5000);
                }
                catch (OperationCanceledException)
                {
                    throw new OperationCanceledException("已取消激活 Process Loopback");
                }
                if (!signaled)
                {
                    throw new TimeoutException("Process Loopback 激活超时");
                }
                if (handler.Hr != 0 || handler.ActivatedObject == null)
                {
                    throw new COMException("Process Loopback 返回错误 (0x" + handler.Hr.ToString("X8") + ")", handler.Hr);
                }
                return (Native.IAudioClient)handler.ActivatedObject;
            }
            finally
            {
                Marshal.FreeCoTaskMem(pParams);
            }
        }

        private static Native.IAudioClient ActivateSystemLoopbackClient()
        {
            Type enumType = Type.GetTypeFromCLSID(Native.CLSID_MMDeviceEnumerator);
            Native.IMMDeviceEnumerator enumerator = (Native.IMMDeviceEnumerator)Activator.CreateInstance(enumType);
            Native.IMMDevice device;
            int hr = enumerator.GetDefaultAudioEndpoint(0, 0, out device);
            if (hr != 0 || device == null)
            {
                throw new COMException("无法获取默认音频输出设备", hr);
            }
            Guid iidAudioClient = Native.IID_IAudioClient;
            object clientObj;
            hr = device.Activate(ref iidAudioClient, Native.CLSCTX_ALL, IntPtr.Zero, out clientObj);
            if (hr != 0 || clientObj == null)
            {
                throw new COMException("无法激活音频客户端", hr);
            }
            return (Native.IAudioClient)clientObj;
        }

        private static unsafe int InitAudioClient(
            Native.IAudioClient client,
            bool isProcessMode,
            int targetRate,
            int targetChannels,
            out int actualRate,
            out int actualChannels,
            out bool isFloat32,
            out int bitsPerSample)
        {
            Native.WaveFormatEx wfx = new Native.WaveFormatEx
            {
                wFormatTag = Native.WAVE_FORMAT_PCM,
                nChannels = (ushort)targetChannels,
                nSamplesPerSec = (uint)targetRate,
                wBitsPerSample = 16,
                nBlockAlign = (ushort)(targetChannels * 2),
                nAvgBytesPerSec = (uint)(targetRate * targetChannels * 2),
                cbSize = 0,
            };

            IntPtr pWfx = Marshal.AllocCoTaskMem(Marshal.SizeOf(typeof(Native.WaveFormatEx)));
            try
            {
                Marshal.StructureToPtr(wfx, pWfx, false);
                uint baseFlags = Native.AUDCLNT_STREAMFLAGS_LOOPBACK | Native.AUDCLNT_STREAMFLAGS_EVENTCALLBACK;
                uint convertFlags = baseFlags | Native.AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | Native.AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

                int hr = client.Initialize(
                    Native.AUDCLNT_SHAREMODE_SHARED,
                    isProcessMode ? baseFlags : convertFlags,
                    0,
                    0,
                    pWfx,
                    IntPtr.Zero);

                if (hr == 0)
                {
                    actualRate = targetRate;
                    actualChannels = targetChannels;
                    isFloat32 = false;
                    bitsPerSample = 16;
                    return 0;
                }

                if (isProcessMode)
                {
                    hr = client.Initialize(
                        Native.AUDCLNT_SHAREMODE_SHARED,
                        convertFlags,
                        0,
                        0,
                        pWfx,
                        IntPtr.Zero);
                    if (hr == 0)
                    {
                        actualRate = targetRate;
                        actualChannels = targetChannels;
                        isFloat32 = false;
                        bitsPerSample = 16;
                        return 0;
                    }
                }
            }
            finally
            {
                Marshal.FreeCoTaskMem(pWfx);
            }

            // Fallback: initialize using native device mix format and convert in managed code
            IntPtr pMix = IntPtr.Zero;
            int mixHr = client.GetMixFormat(out pMix);
            if (mixHr != 0 || pMix == IntPtr.Zero)
            {
                actualRate = targetRate;
                actualChannels = targetChannels;
                isFloat32 = false;
                bitsPerSample = 16;
                return mixHr != 0 ? mixHr : -1;
            }
            try
            {
                Native.WaveFormatEx mix = (Native.WaveFormatEx)Marshal.PtrToStructure(pMix, typeof(Native.WaveFormatEx));
                actualRate = (int)mix.nSamplesPerSec;
                actualChannels = mix.nChannels;
                bitsPerSample = mix.wBitsPerSample;
                isFloat32 = false;
                if (mix.wFormatTag == Native.WAVE_FORMAT_IEEE_FLOAT)
                {
                    isFloat32 = true;
                }
                else if (mix.wFormatTag == Native.WAVE_FORMAT_EXTENSIBLE && mix.cbSize >= 22)
                {
                    Guid subType = (Guid)Marshal.PtrToStructure(IntPtr.Add(pMix, 24), typeof(Guid));
                    isFloat32 = (subType == Native.KSDATAFORMAT_SUBTYPE_IEEE_FLOAT);
                }

                int hr2 = client.Initialize(
                    Native.AUDCLNT_SHAREMODE_SHARED,
                    Native.AUDCLNT_STREAMFLAGS_LOOPBACK | Native.AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                    0,
                    0,
                    pMix,
                    IntPtr.Zero);
                return hr2;
            }
            finally
            {
                Native.CoTaskMemFree(pMix);
            }
        }

        private static unsafe int Capture(string mode, uint pid, int targetRate, int targetChannels)
        {
            bool isProcess = string.Equals(mode, "process", StringComparison.OrdinalIgnoreCase);
            if (isProcess && pid == 0)
            {
                EmitStderrJson("{\"type\":\"error\",\"error\":\"未指定有效的目标进程 PID\"}");
                return 2;
            }

            _stopRequested = false;
            _stopCts = new CancellationTokenSource();
            StartStdinWatcher();
            IntPtr hEvent = Native.CreateEvent(IntPtr.Zero, false, false, null);
            lock (_wakeLock)
            {
                _wakeEvent = hEvent;
            }
            Native.IAudioClient client = null;
            Native.IAudioCaptureClient cap = null;

            try
            {
                client = isProcess ? ActivateProcessLoopbackClient(pid) : ActivateSystemLoopbackClient();

                int actualRate;
                int actualChannels;
                bool isFloat32;
                int bitsPerSample;
                int initHr = InitAudioClient(client, isProcess, targetRate, targetChannels, out actualRate, out actualChannels, out isFloat32, out bitsPerSample);
                if (initHr != 0)
                {
                    throw new COMException("IAudioClient.Initialize 失败 (0x" + initHr.ToString("X8") + ")", initHr);
                }

                int evHr = client.SetEventHandle(hEvent);
                if (evHr != 0)
                {
                    throw new COMException("SetEventHandle 失败 (0x" + evHr.ToString("X8") + ")", evHr);
                }

                Guid iidCap = Native.IID_IAudioCaptureClient;
                object capObj;
                int svcHr = client.GetService(ref iidCap, out capObj);
                if (svcHr != 0 || capObj == null)
                {
                    throw new COMException("获取 IAudioCaptureClient 失败 (0x" + svcHr.ToString("X8") + ")", svcHr);
                }
                cap = (Native.IAudioCaptureClient)capObj;

                int startHr = client.Start();
                if (startHr != 0)
                {
                    throw new COMException("IAudioClient.Start 失败 (0x" + startHr.ToString("X8") + ")", startHr);
                }

                int outChannels = targetChannels == 1 ? 1 : 2;
                EmitStderrJson("{\"type\":\"ready\",\"mode\":\"" + (isProcess ? "process" : "system")
                    + "\",\"pid\":" + pid
                    + ",\"sampleRate\":" + actualRate
                    + ",\"channels\":" + outChannels
                    + ",\"nativeChannels\":" + actualChannels
                    + ",\"float32\":" + (isFloat32 ? "true" : "false")
                    + "}");

                Stream stdout = Console.OpenStandardOutput();
                int chunkBytes = Math.Max(256, (actualRate / 50)) * outChannels * 2; // exact 20ms
                byte[] outChunk = new byte[chunkBytes];
                int outPos = 0;
                float vuPeak = 0f;
                Stopwatch sw = Stopwatch.StartNew();
                long lastVuMs = sw.ElapsedMilliseconds;
                long lastPidCheckMs = sw.ElapsedMilliseconds;

                while (!_stopRequested)
                {
                    Native.WaitForSingleObject(hEvent, 15);
                    if (_stopRequested) break;

                    if (isProcess && (sw.ElapsedMilliseconds - lastPidCheckMs) >= 1000)
                    {
                        lastPidCheckMs = sw.ElapsedMilliseconds;
                        bool alive = false;
                        try
                        {
                            using (Process tp = Process.GetProcessById((int)pid))
                            {
                                alive = !tp.HasExited;
                            }
                        }
                        catch { alive = false; }
                        if (!alive)
                        {
                            EmitStderrJson("{\"type\":\"error\",\"error\":\"目标进程已退出，采集已停止\"}");
                            return 4;
                        }
                    }

                    uint packetSize = 0;
                    int pHr = cap.GetNextPacketSize(out packetSize);
                    if (pHr != 0)
                    {
                        if (pHr == unchecked((int)0x88890004)) // AUDCLNT_E_DEVICE_INVALIDATED
                        {
                            EmitStderrJson("{\"type\":\"error\",\"error\":\"默认音频输出设备已变化，请重新开启\"}");
                            return 3;
                        }
                        EmitStderrJson("{\"type\":\"error\",\"error\":\"音频采集读取失败 (0x" + pHr.ToString("X8") + ")\"}");
                        return 5;
                    }

                    while (packetSize > 0 && !_stopRequested)
                    {
                        IntPtr pData;
                        uint numFrames;
                        uint flags;
                        ulong devPos;
                        ulong qpcPos;
                        int gHr = cap.GetBuffer(out pData, out numFrames, out flags, out devPos, out qpcPos);
                        if (gHr != 0) break;

                        try
                        {
                            bool silent = (flags & Native.AUDCLNT_BUFFERFLAGS_SILENT) != 0 || pData == IntPtr.Zero;
                            if (silent)
                            {
                                int totalBytes = (int)numFrames * outChannels * 2;
                                int rem = totalBytes;
                                while (rem > 0)
                                {
                                    int space = chunkBytes - outPos;
                                    int n = rem < space ? rem : space;
                                    Array.Clear(outChunk, outPos, n);
                                    outPos += n;
                                    rem -= n;
                                    if (outPos >= chunkBytes)
                                    {
                                        stdout.Write(outChunk, 0, chunkBytes);
                                        outPos = 0;
                                    }
                                }
                            }
                            else if (!isFloat32 && bitsPerSample == 16 && actualChannels == outChannels)
                            {
                                int totalBytes = (int)numFrames * outChannels * 2;
                                short* sPtr = (short*)pData.ToPointer();
                                int sampleCount = (int)numFrames * outChannels;
                                for (int s = 0; s < sampleCount; s += 8)
                                {
                                    int v = sPtr[s];
                                    float av = (v < 0 ? -v : v) / 32768f;
                                    if (av > vuPeak) vuPeak = av;
                                }
                                int srcOff = 0;
                                while (srcOff < totalBytes)
                                {
                                    int space = chunkBytes - outPos;
                                    int n = (totalBytes - srcOff) < space ? (totalBytes - srcOff) : space;
                                    Marshal.Copy(IntPtr.Add(pData, srcOff), outChunk, outPos, n);
                                    outPos += n;
                                    srcOff += n;
                                    if (outPos >= chunkBytes)
                                    {
                                        stdout.Write(outChunk, 0, chunkBytes);
                                        outPos = 0;
                                    }
                                }
                            }
                            else
                            {
                                // Convert Float32, Int16, Int24, or Int32 with arbitrary channel count to target Int16LE
                                if (!isFloat32 && bitsPerSample != 16 && bitsPerSample != 24 && bitsPerSample != 32)
                                {
                                    throw new NotSupportedException("不支持的音频位深: " + bitsPerSample + "-bit PCM");
                                }
                                for (uint f = 0; f < numFrames; f++)
                                {
                                    float l = 0f;
                                    float r = 0f;
                                    if (isFloat32)
                                    {
                                        float* fPtr = (float*)pData.ToPointer() + (f * actualChannels);
                                        l = fPtr[0];
                                        r = actualChannels > 1 ? fPtr[1] : l;
                                    }
                                    else if (bitsPerSample == 16)
                                    {
                                        short* sPtr = (short*)pData.ToPointer() + (f * actualChannels);
                                        l = sPtr[0] / 32768f;
                                        r = actualChannels > 1 ? (sPtr[1] / 32768f) : l;
                                    }
                                    else if (bitsPerSample == 24)
                                    {
                                        byte* bPtr = (byte*)pData.ToPointer() + (f * actualChannels * 3);
                                        int sl24 = (bPtr[0] << 8) | (bPtr[1] << 16) | (bPtr[2] << 24);
                                        l = sl24 / 2147483648f;
                                        if (actualChannels > 1)
                                        {
                                            int sr24 = (bPtr[3] << 8) | (bPtr[4] << 16) | (bPtr[5] << 24);
                                            r = sr24 / 2147483648f;
                                        }
                                        else
                                        {
                                            r = l;
                                        }
                                    }
                                    else if (bitsPerSample == 32)
                                    {
                                        int* iPtr = (int*)pData.ToPointer() + (f * actualChannels);
                                        l = iPtr[0] / 2147483648f;
                                        r = actualChannels > 1 ? (iPtr[1] / 2147483648f) : l;
                                    }
                                    if (l > 1f) l = 1f; else if (l < -1f) l = -1f;
                                    if (r > 1f) r = 1f; else if (r < -1f) r = -1f;
                                    float al = l < 0f ? -l : l;
                                    float ar = r < 0f ? -r : r;
                                    if (al > vuPeak) vuPeak = al;
                                    if (ar > vuPeak) vuPeak = ar;

                                    if (outChannels == 1)
                                    {
                                        float m = 0.5f * (l + r);
                                        short sv = m < 0f ? (short)Math.Round(m * 32768f) : (short)Math.Round(m * 32767f);
                                        outChunk[outPos++] = (byte)(sv & 0xFF);
                                        outChunk[outPos++] = (byte)((sv >> 8) & 0xFF);
                                    }
                                    else
                                    {
                                        short sl = l < 0f ? (short)Math.Round(l * 32768f) : (short)Math.Round(l * 32767f);
                                        short sr = r < 0f ? (short)Math.Round(r * 32768f) : (short)Math.Round(r * 32767f);
                                        outChunk[outPos++] = (byte)(sl & 0xFF);
                                        outChunk[outPos++] = (byte)((sl >> 8) & 0xFF);
                                        outChunk[outPos++] = (byte)(sr & 0xFF);
                                        outChunk[outPos++] = (byte)((sr >> 8) & 0xFF);
                                    }
                                    if (outPos >= chunkBytes)
                                    {
                                        stdout.Write(outChunk, 0, chunkBytes);
                                        outPos = 0;
                                    }
                                }
                            }
                        }
                        finally
                        {
                            cap.ReleaseBuffer(numFrames);
                        }

                        if (cap.GetNextPacketSize(out packetSize) != 0)
                        {
                            packetSize = 0;
                        }
                    }

                    stdout.Flush();
                    long nowMs = sw.ElapsedMilliseconds;
                    if (nowMs - lastVuMs >= 80)
                    {
                        lastVuMs = nowMs;
                        EmitStderrJson("{\"type\":\"vu\",\"peak\":" + vuPeak.ToString("0.000", System.Globalization.CultureInfo.InvariantCulture) + "}");
                        vuPeak = 0f;
                    }
                }
                return 0;
            }
            catch (OperationCanceledException)
            {
                return 0;
            }
            catch (IOException)
            {
                return 0; // Parent closed stdout pipe
            }
            catch (Exception ex)
            {
                EmitStderrJson("{\"type\":\"error\",\"error\":\"" + JsonEsc(ex.Message) + "\"}");
                return 1;
            }
            finally
            {
                if (client != null)
                {
                    try { client.Stop(); } catch { }
                }
                lock (_wakeLock)
                {
                    _wakeEvent = IntPtr.Zero;
                }
                if (hEvent != IntPtr.Zero)
                {
                    try { Native.CloseHandle(hEvent); } catch { }
                }
                CancellationTokenSource cts = _stopCts;
                _stopCts = null;
                if (cts != null)
                {
                    try { cts.Dispose(); } catch { }
                }
            }
        }

        [MTAThread]
        private static int Main(string[] args)
        {
            if (args.Length == 0 || Array.IndexOf(args, "--list-sessions") >= 0)
            {
                return ListSessions();
            }

            if (Array.IndexOf(args, "--capture") >= 0)
            {
                string mode = "system";
                uint pid = 0;
                int rate = 48000;
                int channels = 2;

                foreach (string a in args)
                {
                    if (a.StartsWith("--mode=", StringComparison.OrdinalIgnoreCase))
                        mode = a.Substring(7).Trim();
                    else if (a.StartsWith("--pid=", StringComparison.OrdinalIgnoreCase))
                        uint.TryParse(a.Substring(6).Trim(), out pid);
                    else if (a.StartsWith("--rate=", StringComparison.OrdinalIgnoreCase))
                        int.TryParse(a.Substring(7).Trim(), out rate);
                    else if (a.StartsWith("--channels=", StringComparison.OrdinalIgnoreCase))
                        int.TryParse(a.Substring(11).Trim(), out channels);
                }
                if (rate != 24000 && rate != 44100 && rate != 48000) rate = 48000;
                if (channels != 1 && channels != 2) channels = 2;
                return Capture(mode, pid, rate, channels);
            }

            EmitStderrJson("{\"type\":\"error\",\"error\":\"未知参数，支持 --list-sessions 或 --capture\"}");
            return 2;
        }
    }
}
