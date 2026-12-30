using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace VivoBtHelper
{
    internal static class Program
    {
        private const int AF_BTH = 32;
        private const int SOCK_STREAM = 1;
        private const int BTHPROTO_RFCOMM = 3;
        private const int SOL_SOCKET = 0xFFFF;
        private const int SO_SNDTIMEO = 0x1005;
        private const int SO_RCVTIMEO = 0x1006;
        private const uint BLUETOOTH_SERVICE_DISABLE = 0x00;
        private const uint BLUETOOTH_SERVICE_ENABLE = 0x01;
        private const string DEFAULT_VIVO_GAIA_UUID = "00000837-d102-11e1-9b23-00025b00a5a5";

        private static readonly object StdoutLock = new object();

        [StructLayout(LayoutKind.Sequential)]
        private struct SYSTEMTIME
        {
            public ushort wYear;
            public ushort wMonth;
            public ushort wDayOfWeek;
            public ushort wDay;
            public ushort wHour;
            public ushort wMinute;
            public ushort wSecond;
            public ushort wMilliseconds;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct BLUETOOTH_DEVICE_INFO
        {
            public uint dwSize;
            public ulong address;
            public uint ulClassofDevice;
            public int fConnected;
            public int fRemembered;
            public int fAuthenticated;
            public SYSTEMTIME stLastSeen;
            public SYSTEMTIME stLastUsed;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 248)]
            public string szName;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct BLUETOOTH_RADIO_INFO
        {
            public uint dwSize;
            public ulong address;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 248)]
            public string szName;
            public uint ulClassofDevice;
            public ushort lmpSubversion;
            public ushort manufacturer;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BLUETOOTH_DEVICE_SEARCH_PARAMS
        {
            public uint dwSize;
            public int fReturnAuthenticated;
            public int fReturnRemembered;
            public int fReturnUnknown;
            public int fReturnConnected;
            public int fIssueInquiry;
            public byte cTimeoutMultiplier;
            public IntPtr hRadio;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BLUETOOTH_FIND_RADIO_PARAMS
        {
            public uint dwSize;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct SOCKADDR_BTH
        {
            public ushort addressFamily;
            public ulong btAddr;
            public Guid serviceClassId;
            public uint port;
        }

        [DllImport("bthprops.cpl", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr BluetoothFindFirstDevice(ref BLUETOOTH_DEVICE_SEARCH_PARAMS pbtsp, ref BLUETOOTH_DEVICE_INFO pbtdi);

        [DllImport("bthprops.cpl", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern int BluetoothFindNextDevice(IntPtr hFind, ref BLUETOOTH_DEVICE_INFO pbtdi);

        [DllImport("bthprops.cpl", SetLastError = true)]
        private static extern int BluetoothFindDeviceClose(IntPtr hFind);

        [DllImport("bthprops.cpl", SetLastError = true)]
        private static extern IntPtr BluetoothFindFirstRadio(ref BLUETOOTH_FIND_RADIO_PARAMS pbtfrp, out IntPtr phRadio);

        [DllImport("bthprops.cpl", SetLastError = true)]
        private static extern int BluetoothFindNextRadio(IntPtr hFind, out IntPtr phRadio);

        [DllImport("bthprops.cpl", SetLastError = true)]
        private static extern int BluetoothFindRadioClose(IntPtr hFind);

        [DllImport("bthprops.cpl", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint BluetoothGetRadioInfo(IntPtr hRadio, ref BLUETOOTH_RADIO_INFO pRadioInfo);

        [DllImport("bthprops.cpl", SetLastError = true)]
        private static extern uint BluetoothSetServiceState(IntPtr hRadio, ref BLUETOOTH_DEVICE_INFO pbtdi, ref Guid pGuidService, uint dwServiceFlags);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern int CloseHandle(IntPtr hObject);

        [DllImport("ws2_32.dll")]
        private static extern int WSAStartup(ushort wVersionRequested, byte[] lpWSAData);

        [DllImport("ws2_32.dll")]
        private static extern int WSACleanup();

        [DllImport("ws2_32.dll")]
        private static extern int WSAGetLastError();

        [DllImport("ws2_32.dll")]
        private static extern IntPtr socket(int af, int type, int protocol);

        [DllImport("ws2_32.dll")]
        private static extern int connect(IntPtr s, ref SOCKADDR_BTH name, int namelen);

        [DllImport("ws2_32.dll")]
        private static extern int closesocket(IntPtr s);

        [DllImport("ws2_32.dll")]
        private static extern int send(IntPtr s, byte[] buf, int len, int flags);

        [DllImport("ws2_32.dll")]
        private static extern int recv(IntPtr s, byte[] buf, int len, int flags);

        [DllImport("ws2_32.dll")]
        private static extern int setsockopt(IntPtr s, int level, int optname, ref uint optval, int optlen);

        private sealed class StopFlag
        {
            public volatile bool Value;
        }

        private sealed class PairedDeviceInfo
        {
            public string Name;
            public string Mac;
            public bool Connected;
            public bool Remembered;
            public bool Authenticated;
        }

        private sealed class RadioItem
        {
            public string Name;
            public string Mac;
        }

        private static int Main(string[] args)
        {
            Console.OutputEncoding = Encoding.UTF8;
            Console.InputEncoding = Encoding.UTF8;

            if (args == null || args.Length == 0)
            {
                WriteJsonLine("{\"ok\":false,\"error\":\"Usage: vivo-bt-helper.exe <list|service|rfcomm>\"}");
                return 1;
            }

            string cmd = (args[0] ?? "").Trim().ToLowerInvariant();
            if (cmd == "list")
            {
                return RunList();
            }
            if (cmd == "service")
            {
                if (args.Length < 3)
                {
                    WriteJsonLine("{\"ok\":false,\"error\":\"Usage: service <mac> <enable|disable>\"}");
                    return 1;
                }
                return RunService(args[1], args[2]);
            }
            if (cmd == "rfcomm")
            {
                if (args.Length < 2)
                {
                    WriteJsonLine("{\"event\":\"error\",\"message\":\"Usage: rfcomm <mac> [uuid|-] [port]\"}");
                    return 1;
                }
                string uuid = args.Length >= 3 && !string.IsNullOrEmpty(args[2]) ? args[2] : DEFAULT_VIVO_GAIA_UUID;
                uint port = 0;
                if (args.Length >= 4 && !string.IsNullOrEmpty(args[3]))
                {
                    uint parsedPort;
                    if (!uint.TryParse(args[3].Trim(), out parsedPort) || parsedPort > 30)
                    {
                        WriteJsonLine(string.Format("{{\"event\":\"error\",\"message\":\"非法 RFCOMM 端口号: {0}\"}}", EscapeJson(args[3])));
                        return 1;
                    }
                    port = parsedPort;
                }
                return RunRfcomm(args[1], uuid, port);
            }

            WriteJsonLine(string.Format("{{\"ok\":false,\"error\":\"Unknown command: {0}\"}}", EscapeJson(cmd)));
            return 1;
        }

        private static void WriteJsonLine(string line)
        {
            lock (StdoutLock)
            {
                Console.WriteLine(line);
                Console.Out.Flush();
            }
        }

        private static string EscapeJson(string s)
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
                        if (c < 0x20)
                        {
                            sb.AppendFormat("\\u{0:x4}", (int)c);
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            return sb.ToString();
        }

        private static string FormatMac(ulong addr)
        {
            return string.Format(
                "{0:X2}:{1:X2}:{2:X2}:{3:X2}:{4:X2}:{5:X2}",
                (addr >> 40) & 0xFF,
                (addr >> 32) & 0xFF,
                (addr >> 24) & 0xFF,
                (addr >> 16) & 0xFF,
                (addr >> 8) & 0xFF,
                addr & 0xFF
            );
        }

        private static bool TryParseMac(string mac, out ulong addr, out string cleanUpper)
        {
            addr = 0;
            cleanUpper = "";
            if (string.IsNullOrEmpty(mac)) return false;
            string hex = mac.Replace(":", "").Replace("-", "").Trim();
            if (hex.Length != 12) return false;
            if (!ulong.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out addr))
            {
                return false;
            }
            cleanUpper = FormatMac(addr);
            return true;
        }

        private static List<RadioItem> EnumerateRadios()
        {
            List<RadioItem> radios = new List<RadioItem>();
            BLUETOOTH_FIND_RADIO_PARAMS frp = new BLUETOOTH_FIND_RADIO_PARAMS();
            frp.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_FIND_RADIO_PARAMS));
            IntPtr hRadio = IntPtr.Zero;
            IntPtr hFind = BluetoothFindFirstRadio(ref frp, out hRadio);
            if (hFind == IntPtr.Zero)
            {
                return radios;
            }
            try
            {
                while (hRadio != IntPtr.Zero)
                {
                    try
                    {
                        BLUETOOTH_RADIO_INFO rInfo = new BLUETOOTH_RADIO_INFO();
                        rInfo.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_RADIO_INFO));
                        uint rc = BluetoothGetRadioInfo(hRadio, ref rInfo);
                        if (rc == 0)
                        {
                            RadioItem item = new RadioItem();
                            item.Name = (rInfo.szName ?? "").Trim();
                            item.Mac = FormatMac(rInfo.address);
                            radios.Add(item);
                        }
                    }
                    finally
                    {
                        CloseHandle(hRadio);
                    }
                    IntPtr nextRadio = IntPtr.Zero;
                    if (BluetoothFindNextRadio(hFind, out nextRadio) == 0)
                    {
                        break;
                    }
                    hRadio = nextRadio;
                }
            }
            finally
            {
                BluetoothFindRadioClose(hFind);
            }
            return radios;
        }

        private static List<PairedDeviceInfo> EnumeratePairedBthApi()
        {
            List<PairedDeviceInfo> list = new List<PairedDeviceInfo>();
            BLUETOOTH_DEVICE_SEARCH_PARAMS sp = new BLUETOOTH_DEVICE_SEARCH_PARAMS();
            sp.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_DEVICE_SEARCH_PARAMS));
            sp.fReturnAuthenticated = 1;
            sp.fReturnRemembered = 1;
            sp.fReturnConnected = 1;
            sp.fReturnUnknown = 0;
            sp.fIssueInquiry = 0;
            sp.cTimeoutMultiplier = 0;
            sp.hRadio = IntPtr.Zero;

            BLUETOOTH_DEVICE_INFO info = new BLUETOOTH_DEVICE_INFO();
            info.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_DEVICE_INFO));

            IntPtr hFind = BluetoothFindFirstDevice(ref sp, ref info);
            if (hFind == IntPtr.Zero)
            {
                return list;
            }
            try
            {
                while (true)
                {
                    string mac = FormatMac(info.address);
                    string name = (info.szName ?? "").Trim();
                    PairedDeviceInfo item = new PairedDeviceInfo();
                    item.Name = string.IsNullOrEmpty(name) ? mac : name;
                    item.Mac = mac;
                    item.Connected = info.fConnected != 0;
                    item.Remembered = info.fRemembered != 0;
                    item.Authenticated = info.fAuthenticated != 0;
                    list.Add(item);

                    info = new BLUETOOTH_DEVICE_INFO();
                    info.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_DEVICE_INFO));
                    if (BluetoothFindNextDevice(hFind, ref info) == 0)
                    {
                        break;
                    }
                }
            }
            finally
            {
                BluetoothFindDeviceClose(hFind);
            }
            return list;
        }

        private static string DecodeRegistryName(object raw)
        {
            if (raw == null) return "";
            byte[] bytes = raw as byte[];
            if (bytes != null)
            {
                return Encoding.UTF8.GetString(bytes).TrimEnd('\0').Trim();
            }
            string str = raw as string;
            if (!string.IsNullOrEmpty(str))
            {
                return str.TrimEnd('\0').Trim();
            }
            return "";
        }

        private static List<PairedDeviceInfo> EnumeratePairedRegistry()
        {
            List<PairedDeviceInfo> list = new List<PairedDeviceInfo>();
            try
            {
                using (RegistryKey root = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Devices"))
                {
                    if (root == null) return list;
                    string[] subKeys = root.GetSubKeyNames();
                    for (int i = 0; i < subKeys.Length; i++)
                    {
                        string sub = subKeys[i];
                        if (sub == null || sub.Length != 12) continue;
                        ulong dummy;
                        string mac;
                        if (!TryParseMac(sub, out dummy, out mac)) continue;
                        string name = "";
                        try
                        {
                            using (RegistryKey dk = root.OpenSubKey(sub))
                            {
                                if (dk != null)
                                {
                                    name = DecodeRegistryName(dk.GetValue("Name"));
                                    if (string.IsNullOrEmpty(name))
                                    {
                                        name = DecodeRegistryName(dk.GetValue("LEName"));
                                    }
                                }
                            }
                        }
                        catch
                        {
                            // ignore per-device read error
                        }
                        PairedDeviceInfo item = new PairedDeviceInfo();
                        item.Name = string.IsNullOrEmpty(name) ? mac : name;
                        item.Mac = mac;
                        item.Remembered = true;
                        list.Add(item);
                    }
                }
            }
            catch
            {
                // registry fallback unavailable without permissions
            }
            return list;
        }

        private static int RunList()
        {
            List<RadioItem> radios = EnumerateRadios();
            List<PairedDeviceInfo> rawDevices = EnumeratePairedBthApi();
            if (rawDevices.Count == 0)
            {
                rawDevices = EnumeratePairedRegistry();
            }

            Dictionary<string, PairedDeviceInfo> dedup = new Dictionary<string, PairedDeviceInfo>(StringComparer.OrdinalIgnoreCase);
            List<PairedDeviceInfo> ordered = new List<PairedDeviceInfo>();
            for (int i = 0; i < rawDevices.Count; i++)
            {
                PairedDeviceInfo d = rawDevices[i];
                PairedDeviceInfo existing;
                if (dedup.TryGetValue(d.Mac, out existing))
                {
                    if (d.Connected) existing.Connected = true;
                    if (d.Authenticated) existing.Authenticated = true;
                    if (d.Remembered) existing.Remembered = true;
                    if (existing.Name == existing.Mac && !string.IsNullOrEmpty(d.Name) && d.Name != d.Mac)
                    {
                        existing.Name = d.Name;
                    }
                }
                else
                {
                    dedup[d.Mac] = d;
                    ordered.Add(d);
                }
            }

            StringBuilder sb = new StringBuilder();
            sb.Append("{\"ok\":true,\"radios\":[");
            for (int i = 0; i < radios.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.AppendFormat(
                    "{{\"name\":\"{0}\",\"mac\":\"{1}\"}}",
                    EscapeJson(radios[i].Name),
                    EscapeJson(radios[i].Mac)
                );
            }
            sb.Append("],\"devices\":[");
            for (int i = 0; i < ordered.Count; i++)
            {
                if (i > 0) sb.Append(',');
                PairedDeviceInfo d = ordered[i];
                sb.AppendFormat(
                    "{{\"name\":\"{0}\",\"mac\":\"{1}\",\"connected\":{2},\"remembered\":{3},\"authenticated\":{4}}}",
                    EscapeJson(d.Name),
                    EscapeJson(d.Mac),
                    d.Connected ? "true" : "false",
                    d.Remembered ? "true" : "false",
                    d.Authenticated ? "true" : "false"
                );
            }
            sb.Append("]}");
            WriteJsonLine(sb.ToString());
            return 0;
        }

        private static string ErrorCodeLabel(uint rc)
        {
            switch (rc)
            {
                case 0: return "ERROR_SUCCESS";
                case 5: return "ERROR_ACCESS_DENIED";
                case 87: return "ERROR_INVALID_PARAMETER";
                case 1168: return "ERROR_NOT_FOUND";
                default: return string.Format("WinError {0}", rc);
            }
        }

        private static int RunService(string macStr, string action)
        {
            ulong addr;
            string cleanMac;
            if (!TryParseMac(macStr, out addr, out cleanMac))
            {
                WriteJsonLine(string.Format("{{\"ok\":false,\"detail\":\"非法 MAC 地址: {0}\"}}", EscapeJson(macStr)));
                return 1;
            }

            bool enable;
            string actNorm = (action ?? "").Trim().ToLowerInvariant();
            if (actNorm == "enable" || actNorm == "connect" || actNorm == "on" || actNorm == "1")
            {
                enable = true;
            }
            else if (actNorm == "disable" || actNorm == "disconnect" || actNorm == "off" || actNorm == "0")
            {
                enable = false;
            }
            else
            {
                WriteJsonLine("{\"ok\":false,\"detail\":\"操作必须是 enable 或 disable\"}");
                return 1;
            }

            BLUETOOTH_FIND_RADIO_PARAMS frp = new BLUETOOTH_FIND_RADIO_PARAMS();
            frp.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_FIND_RADIO_PARAMS));
            IntPtr hRadio = IntPtr.Zero;
            IntPtr hFind = BluetoothFindFirstRadio(ref frp, out hRadio);
            if (hFind == IntPtr.Zero || hRadio == IntPtr.Zero)
            {
                int werr = Marshal.GetLastWin32Error();
                if (hFind != IntPtr.Zero) BluetoothFindRadioClose(hFind);
                WriteJsonLine(string.Format(
                    "{{\"ok\":false,\"code\":{0},\"detail\":\"未找到本机蓝牙适配器（WinError {0}）\"}}",
                    werr
                ));
                return 1;
            }
            BluetoothFindRadioClose(hFind);

            try
            {
                BLUETOOTH_DEVICE_INFO devInfo = new BLUETOOTH_DEVICE_INFO();
                devInfo.dwSize = (uint)Marshal.SizeOf(typeof(BLUETOOTH_DEVICE_INFO));
                devInfo.address = addr;

                uint flags = enable ? BLUETOOTH_SERVICE_ENABLE : BLUETOOTH_SERVICE_DISABLE;
                string[] svcNames = new string[] { "A2DP", "HFP", "AVRCP" };
                Guid[] svcGuids = new Guid[]
                {
                    new Guid("0000110B-0000-1000-8000-00805F9B34FB"),
                    new Guid("0000111E-0000-1000-8000-00805F9B34FB"),
                    new Guid("0000110E-0000-1000-8000-00805F9B34FB"),
                };

                bool allOk = true;
                StringBuilder details = new StringBuilder();
                StringBuilder resJson = new StringBuilder("{");
                for (int i = 0; i < svcNames.Length; i++)
                {
                    Guid g = svcGuids[i];
                    uint rc = BluetoothSetServiceState(hRadio, ref devInfo, ref g, flags);
                    bool ok = (rc == 0);
                    allOk = allOk && ok;
                    if (i > 0)
                    {
                        details.Append(", ");
                        resJson.Append(',');
                    }
                    details.AppendFormat("{0}={1}", svcNames[i], ok ? "OK" : ErrorCodeLabel(rc));
                    resJson.AppendFormat("\"{0}\":{1}", svcNames[i], rc);
                }
                resJson.Append('}');

                string fullDetail = string.Format("本机{0} {1}: {2}", enable ? "连接" : "断开", cleanMac, details.ToString());
                WriteJsonLine(string.Format(
                    "{{\"ok\":{0},\"detail\":\"{1}\",\"results\":{2}}}",
                    allOk ? "true" : "false",
                    EscapeJson(fullDetail),
                    resJson.ToString()
                ));
                return allOk ? 0 : 1;
            }
            finally
            {
                CloseHandle(hRadio);
            }
        }

        private static byte[] ParseHex(string hex)
        {
            string s = (hex ?? "").Replace(" ", "").Replace("\t", "").Trim();
            if (s.Length == 0 || (s.Length % 2) != 0) return null;
            byte[] buf = new byte[s.Length / 2];
            for (int i = 0; i < buf.Length; i++)
            {
                byte b;
                if (!byte.TryParse(s.Substring(i * 2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out b))
                {
                    return null;
                }
                buf[i] = b;
            }
            return buf;
        }

        private static string ToHex(byte[] buf, int len)
        {
            StringBuilder sb = new StringBuilder(len * 2);
            for (int i = 0; i < len; i++)
            {
                sb.AppendFormat("{0:X2}", buf[i]);
            }
            return sb.ToString();
        }

        private static int RunRfcomm(string macStr, string uuidStr, uint port)
        {
            ulong addr;
            string cleanMac;
            if (!TryParseMac(macStr, out addr, out cleanMac))
            {
                WriteJsonLine(string.Format("{{\"event\":\"error\",\"message\":\"非法 MAC 地址: {0}\"}}", EscapeJson(macStr)));
                return 1;
            }

            Guid serviceGuid = Guid.Empty;
            string cleanUuid = (uuidStr ?? "").Trim();
            if (!string.IsNullOrEmpty(cleanUuid) &&
                cleanUuid != "-" &&
                !string.Equals(cleanUuid, "none", StringComparison.OrdinalIgnoreCase) &&
                cleanUuid != "0")
            {
                try
                {
                    serviceGuid = new Guid(cleanUuid);
                }
                catch
                {
                    WriteJsonLine(string.Format("{{\"event\":\"error\",\"message\":\"非法服务 UUID: {0}\"}}", EscapeJson(uuidStr)));
                    return 1;
                }
            }

            byte[] wsaData = new byte[512];
            int wsaRc = WSAStartup(0x0202, wsaData);
            if (wsaRc != 0)
            {
                WriteJsonLine(string.Format("{{\"event\":\"error\",\"code\":{0},\"message\":\"WSAStartup 失败 ({0})\"}}", wsaRc));
                return 1;
            }

            try
            {
                IntPtr sock = socket(AF_BTH, SOCK_STREAM, BTHPROTO_RFCOMM);
                IntPtr invalidSocket = new IntPtr(-1);
                if (sock == IntPtr.Zero || sock == invalidSocket)
                {
                    int err = WSAGetLastError();
                    WriteJsonLine(string.Format("{{\"event\":\"error\",\"code\":{0},\"message\":\"创建蓝牙 socket 失败 (WSA {0})\"}}", err));
                    return 1;
                }

                SOCKADDR_BTH sa = new SOCKADDR_BTH();
                sa.addressFamily = AF_BTH;
                sa.btAddr = addr;
                sa.serviceClassId = serviceGuid;
                sa.port = port;

                int saLen = Marshal.SizeOf(typeof(SOCKADDR_BTH));
                if (connect(sock, ref sa, saLen) != 0)
                {
                    int err = WSAGetLastError();
                    closesocket(sock);
                    WriteJsonLine(string.Format(
                        "{{\"event\":\"error\",\"code\":{0},\"message\":\"RFCOMM 连接失败 (WSA {0})。请确认耳机已与 Windows 配对、已开机在范围内，且未被其他设备或控制软件独占通道。\"}}",
                        err
                    ));
                    return 1;
                }

                uint timeoutMs = 1000;
                setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, ref timeoutMs, 4);
                setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, ref timeoutMs, 4);

                WriteJsonLine(string.Format("{{\"event\":\"connected\",\"mac\":\"{0}\"}}", EscapeJson(cleanMac)));

                StopFlag stopFlag = new StopFlag();
                Thread readerThread = new Thread(delegate()
                {
                    byte[] rxBuf = new byte[1024];
                    while (!stopFlag.Value)
                    {
                        int n = recv(sock, rxBuf, rxBuf.Length, 0);
                        if (n > 0)
                        {
                            WriteJsonLine(string.Format("{{\"event\":\"rx\",\"hex\":\"{0}\"}}", ToHex(rxBuf, n)));
                            continue;
                        }
                        if (n == 0)
                        {
                            if (!stopFlag.Value)
                            {
                                WriteJsonLine("{\"event\":\"closed\",\"reason\":\"remote\"}");
                            }
                            break;
                        }
                        int err = WSAGetLastError();
                        if (err == 10060 || err == 10035)
                        {
                            continue;
                        }
                        if (!stopFlag.Value)
                        {
                            WriteJsonLine(string.Format("{{\"event\":\"closed\",\"code\":{0},\"reason\":\"recv-error\"}}", err));
                        }
                        break;
                    }
                });
                readerThread.IsBackground = true;
                readerThread.Start();

                try
                {
                    string line;
                    while ((line = Console.In.ReadLine()) != null)
                    {
                        string trimmed = line.Trim();
                        if (trimmed.Length == 0) continue;
                        if (string.Equals(trimmed, "CLOSE", StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(trimmed, "QUIT", StringComparison.OrdinalIgnoreCase))
                        {
                            break;
                        }
                        if (trimmed.StartsWith("TX ", StringComparison.OrdinalIgnoreCase))
                        {
                            byte[] payload = ParseHex(trimmed.Substring(3));
                            if (payload != null && payload.Length > 0)
                            {
                                int offset = 0;
                                bool sendFailed = false;
                                while (offset < payload.Length)
                                {
                                    byte[] slice;
                                    if (offset == 0)
                                    {
                                        slice = payload;
                                    }
                                    else
                                    {
                                        int rem = payload.Length - offset;
                                        slice = new byte[rem];
                                        Buffer.BlockCopy(payload, offset, slice, 0, rem);
                                    }
                                    int sent = send(sock, slice, slice.Length, 0);
                                    if (sent <= 0)
                                    {
                                        int err = WSAGetLastError();
                                        WriteJsonLine(string.Format("{{\"event\":\"error\",\"code\":{0},\"message\":\"RFCOMM 发送失败 (WSA {0})\"}}", err));
                                        sendFailed = true;
                                        break;
                                    }
                                    offset += sent;
                                }
                                if (sendFailed) break;
                            }
                        }
                    }
                }
                catch
                {
                    // stdin closed or aborted
                }
                finally
                {
                    stopFlag.Value = true;
                    try { closesocket(sock); } catch { }
                    try { readerThread.Join(1200); } catch { }
                }

                WriteJsonLine("{\"event\":\"closed\",\"reason\":\"local\"}");
                return 0;
            }
            finally
            {
                try { WSACleanup(); } catch { }
            }
        }
    }
}
