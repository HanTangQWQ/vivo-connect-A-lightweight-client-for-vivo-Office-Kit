using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Devices.Bluetooth.GenericAttributeProfile;
using Windows.Foundation;
using Windows.Storage.Streams;

namespace VivoStylusHelper
{
    internal static class Program
    {
        private static readonly Guid SVC_DEVICE_INFO = new Guid("0000180a-0000-1000-8000-00805f9b34fb");
        private static readonly Guid CHAR_MODEL = new Guid("00002a24-0000-1000-8000-00805f9b34fb");
        private static readonly Guid CHAR_SERIAL = new Guid("00002a25-0000-1000-8000-00805f9b34fb");
        private static readonly Guid CHAR_FIRMWARE = new Guid("00002a26-0000-1000-8000-00805f9b34fb");
        private static readonly Guid CHAR_HARDWARE = new Guid("00002a27-0000-1000-8000-00805f9b34fb");
        private static readonly Guid CHAR_MANUFACTURER = new Guid("00002a29-0000-1000-8000-00805f9b34fb");

        private static readonly Guid SVC_BATTERY = new Guid("0000180f-0000-1000-8000-00805f9b34fb");
        private static readonly Guid CHAR_BATTERY_LEVEL = new Guid("00002a19-0000-1000-8000-00805f9b34fb");

        private static readonly Guid SVC_VIVO_PEN = new Guid("165b0001-b5a3-f393-e0a9-e50e24dcca9e");
        private static readonly Guid CHAR_VIVO_CTRL = new Guid("165b0002-b5a3-f393-e0a9-e50e24dcca9e");
        private static readonly Guid CHAR_VIVO_CHARGE = new Guid("165b0003-b5a3-f393-e0a9-e50e24dcca9e");
        private static readonly Guid CHAR_VIVO_BUTTON = new Guid("165b0004-b5a3-f393-e0a9-e50e24dcca9e");
        private static readonly Guid CHAR_VIVO_PRESSURE = new Guid("165b0005-b5a3-f393-e0a9-e50e24dcca9e");
        private static readonly Guid CHAR_VIVO_SHAKE = new Guid("165b0006-b5a3-f393-e0a9-e50e24dcca9e");

        private static readonly Guid SVC_NORDIC_UART = new Guid("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
        private static readonly Guid CHAR_UART_TX = new Guid("6e400003-b5a3-f393-e0a9-e50e24dcca9e");

        private static readonly Guid SVC_IMU = new Guid("165b0100-b5a3-f393-e0a9-e50e24dcca9e");
        private static readonly Guid CHAR_IMU_DATA = new Guid("165b0102-b5a3-f393-e0a9-e50e24dcca9e");

        private const ushort VIVO_COMPANY_ID = 0x0837;

        private const uint INPUT_MOUSE = 0;
        private const uint INPUT_KEYBOARD = 1;
        private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        private const uint KEYEVENTF_KEYUP = 0x0002;
        private const uint MOUSEEVENTF_MOVE = 0x0001;
        private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        private const uint MOUSEEVENTF_LEFTUP = 0x0004;
        private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        private const uint MOUSEEVENTF_WHEEL = 0x0800;
        private const uint MOUSEEVENTF_HWHEEL = 0x1000;
        private const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
        private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
        private const int SM_XVIRTUALSCREEN = 76;
        private const int SM_YVIRTUALSCREEN = 77;
        private const int SM_CXVIRTUALSCREEN = 78;
        private const int SM_CYVIRTUALSCREEN = 79;
        private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [DllImport("user32.dll")]
        private static extern int GetSystemMetrics(int nIndex);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("dwmapi.dll")]
        private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

        private static void InitDpiAwareness()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (IntPtr)(-4)
                SetProcessDpiAwarenessContext(new IntPtr(-4));
            }
            catch
            {
                try { SetProcessDPIAware(); } catch { }
            }
        }

        private static void SendMouseAbs(int px, int py, uint flags, uint mouseData)
        {
            int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            int vw = Math.Max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN));
            int vh = Math.Max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN));
            long nx = ((long)(px - vx) * 65535L) / Math.Max(1, vw - 1);
            long ny = ((long)(py - vy) * 65535L) / Math.Max(1, vh - 1);
            if (nx < 0) nx = 0; else if (nx > 65535) nx = 65535;
            if (ny < 0) ny = 0; else if (ny > 65535) ny = 65535;

            var input = new INPUT
            {
                type = INPUT_MOUSE,
                U = new InputUnion
                {
                    mi = new MOUSEINPUT
                    {
                        dx = (int)nx,
                        dy = (int)ny,
                        mouseData = mouseData,
                        dwFlags = flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                        time = 0,
                        dwExtraInfo = IntPtr.Zero,
                    }
                }
            };
            SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT)));
        }

        private static int RunMouseBridge()
        {
            InitDpiAwareness();
            Emit("{\"event\":\"ready\"}");
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                string cmd = line.Trim();
                if (cmd.Length == 0) continue;
                if (cmd.Equals("QUIT", StringComparison.OrdinalIgnoreCase) || cmd.Equals("CLOSE", StringComparison.OrdinalIgnoreCase))
                {
                    break;
                }
                string[] parts = cmd.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length == 0) continue;
                string op = parts[0].ToUpperInvariant();
                try
                {
                    if (op == "MOVE" && parts.Length >= 3)
                    {
                        int px, py;
                        if (int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out px) &&
                            int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out py))
                        {
                            SendMouseAbs(px, py, MOUSEEVENTF_MOVE, 0);
                        }
                        continue;
                    }
                    if ((op == "DOWN" || op == "UP") && parts.Length >= 3)
                    {
                        int px, py;
                        if (int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out px) &&
                            int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out py))
                        {
                            string btn = parts.Length >= 4 ? parts[3].ToLowerInvariant() : "left";
                            uint flag = op == "DOWN"
                                ? (btn == "right" ? MOUSEEVENTF_RIGHTDOWN : (btn == "middle" ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_LEFTDOWN))
                                : (btn == "right" ? MOUSEEVENTF_RIGHTUP : (btn == "middle" ? MOUSEEVENTF_MIDDLEUP : MOUSEEVENTF_LEFTUP));
                            SendMouseAbs(px, py, MOUSEEVENTF_MOVE | flag, 0);
                        }
                        continue;
                    }
                    if ((op == "WHEEL" || op == "HWHEEL") && parts.Length >= 4)
                    {
                        int px, py, delta;
                        if (int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out px) &&
                            int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out py) &&
                            int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out delta))
                        {
                            uint wf = op == "HWHEEL" ? MOUSEEVENTF_HWHEEL : MOUSEEVENTF_WHEEL;
                            SendMouseAbs(px, py, MOUSEEVENTF_MOVE | wf, unchecked((uint)delta));
                        }
                        continue;
                    }
                    if (op == "WINRECT" && parts.Length >= 2)
                    {
                        long hwndVal;
                        if (!long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out hwndVal) || hwndVal <= 0)
                        {
                            Emit("{\"event\":\"winrect\",\"hwnd\":0,\"ok\":false}");
                            continue;
                        }
                        IntPtr hwnd = new IntPtr(hwndVal);
                        RECT r;
                        bool ok = false;
                        try
                        {
                            ok = DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) == 0;
                        }
                        catch
                        {
                            r = new RECT();
                        }
                        if (!ok)
                        {
                            ok = GetWindowRect(hwnd, out r);
                        }
                        int w = ok ? (r.Right - r.Left) : 0;
                        int h = ok ? (r.Bottom - r.Top) : 0;
                        if (ok && w > 0 && h > 0)
                        {
                            Emit(string.Format(
                                CultureInfo.InvariantCulture,
                                "{{\"event\":\"winrect\",\"hwnd\":{0},\"ok\":true,\"x\":{1},\"y\":{2},\"w\":{3},\"h\":{4}}}",
                                hwndVal, r.Left, r.Top, w, h
                            ));
                        }
                        else
                        {
                            Emit(string.Format(CultureInfo.InvariantCulture, "{{\"event\":\"winrect\",\"hwnd\":{0},\"ok\":false}}", hwndVal));
                        }
                        continue;
                    }
                }
                catch { }
            }
            return 0;
        }

        private static readonly object StdoutLock = new object();

        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT
        {
            public uint type;
            public InputUnion U;
        }

        [StructLayout(LayoutKind.Explicit)]
        private struct InputUnion
        {
            [FieldOffset(0)]
            public MOUSEINPUT mi;
            [FieldOffset(0)]
            public KEYBDINPUT ki;
            [FieldOffset(0)]
            public HARDWAREINPUT hi;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        private static void GetForegroundAppInfo(out string procName, out string title)
        {
            procName = "";
            title = "";
            try
            {
                IntPtr hwnd = GetForegroundWindow();
                if (hwnd == IntPtr.Zero) return;
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid != 0)
                {
                    try
                    {
                        using (var p = Process.GetProcessById((int)pid))
                        {
                            procName = p.ProcessName ?? "";
                        }
                    }
                    catch { }
                }
                var sb = new StringBuilder(256);
                int len = GetWindowText(hwnd, sb, sb.Capacity);
                if (len > 0) title = sb.ToString();
            }
            catch { }
        }

        private sealed class ScanEntry
        {
            public ulong Address;
            public string Mac;
            public string Name;
            public short Rssi;
            public ushort MfgId;
            public string MfgHex;
            public bool IsLikelyStylus;
        }

        private static Task<T> AwaitOp<T>(IAsyncOperation<T> op)
        {
            var tcs = new TaskCompletionSource<T>();
            op.Completed = (info, status) =>
            {
                try
                {
                    if (status == AsyncStatus.Completed) tcs.SetResult(info.GetResults());
                    else if (status == AsyncStatus.Canceled) tcs.SetCanceled();
                    else tcs.SetException(info.ErrorCode ?? new Exception("AsyncStatus=" + status));
                }
                catch (Exception ex)
                {
                    tcs.SetException(ex);
                }
            };
            return tcs.Task;
        }

        private static string JsonEsc(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            var sb = new StringBuilder(s.Length + 8);
            foreach (char c in s)
            {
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
                            sb.AppendFormat(CultureInfo.InvariantCulture, "\\u{0:x4}", (int)c);
                        else
                            sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        private static string JsonStr(string s)
        {
            if (s == null) return "null";
            return "\"" + JsonEsc(s) + "\"";
        }

        private static void Emit(string json)
        {
            lock (StdoutLock)
            {
                Console.Out.WriteLine(json);
                Console.Out.Flush();
            }
        }

        private static void EmitError(string message, string code = "error")
        {
            Emit("{\"event\":\"error\",\"code\":" + JsonStr(code) + ",\"message\":" + JsonStr(message ?? "Unknown error") + "}");
        }

        private static string FormatMac(ulong addr)
        {
            var bytes = new byte[6];
            for (int i = 5; i >= 0; i--)
            {
                bytes[i] = (byte)(addr & 0xFF);
                addr >>= 8;
            }
            return string.Join(":", bytes.Select(b => b.ToString("X2", CultureInfo.InvariantCulture)));
        }

        private static bool TryParseMac(string raw, out ulong addr)
        {
            addr = 0;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            string hex = Regex.Replace(raw.Trim(), "[^0-9a-fA-F]", "");
            if (hex.Length != 12) return false;
            return ulong.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out addr);
        }

        private static byte[] ReadBuffer(IBuffer buf)
        {
            if (buf == null || buf.Length == 0) return new byte[0];
            var data = new byte[buf.Length];
            using (var dr = DataReader.FromBuffer(buf))
            {
                dr.ReadBytes(data);
            }
            return data;
        }

        private static IBuffer ToBuffer(params byte[] data)
        {
            using (var dw = new DataWriter())
            {
                dw.WriteBytes(data);
                return dw.DetachBuffer();
            }
        }

        private static async Task<string> ReadAsciiCharAsync(GattCharacteristic ch)
        {
            try
            {
                var res = await AwaitOp(ch.ReadValueAsync(BluetoothCacheMode.Uncached));
                if (res.Status != GattCommunicationStatus.Success) return "";
                byte[] bytes = ReadBuffer(res.Value);
                return Encoding.UTF8.GetString(bytes).Trim('\0', ' ', '\r', '\n');
            }
            catch
            {
                return "";
            }
        }

        private static bool IsExtendedKey(ushort vk)
        {
            switch (vk)
            {
                case 0x21: // PRIOR (PageUp)
                case 0x22: // NEXT (PageDown)
                case 0x23: // END
                case 0x24: // HOME
                case 0x25: // LEFT
                case 0x26: // UP
                case 0x27: // RIGHT
                case 0x28: // DOWN
                case 0x2C: // SNAPSHOT (PrintScreen)
                case 0x2D: // INSERT
                case 0x2E: // DELETE
                case 0x5B: // LWIN
                case 0x5C: // RWIN
                case 0x5D: // APPS (ContextMenu)
                case 0x6F: // DIVIDE (Numpad /)
                case 0x90: // NUMLOCK
                case 0xA3: // RCONTROL
                case 0xA5: // RMENU
                case 0xAF: // VOLUME_UP
                case 0xAE: // VOLUME_DOWN
                case 0xAD: // VOLUME_MUTE
                case 0xB0: // MEDIA_NEXT_TRACK
                case 0xB1: // MEDIA_PREV_TRACK
                case 0xB2: // MEDIA_STOP
                case 0xB3: // MEDIA_PLAY_PAUSE
                    return true;
                default:
                    return false;
            }
        }

        private static bool TryResolveKeyToken(string token, out ushort vk)
        {
            vk = 0;
            if (string.IsNullOrWhiteSpace(token)) return false;
            string t = token.Trim().ToUpperInvariant();
            switch (t)
            {
                case "PAGEDOWN":
                case "PGDN":
                case "NEXT": vk = 0x22; return true;
                case "PAGEUP":
                case "PGUP":
                case "PRIOR": vk = 0x21; return true;
                case "LEFT": vk = 0x25; return true;
                case "UP": vk = 0x26; return true;
                case "RIGHT": vk = 0x27; return true;
                case "DOWN": vk = 0x28; return true;
                case "HOME": vk = 0x24; return true;
                case "END": vk = 0x23; return true;
                case "INSERT": vk = 0x2D; return true;
                case "DELETE":
                case "DEL": vk = 0x2E; return true;
                case "ESC":
                case "ESCAPE": vk = 0x1B; return true;
                case "SPACE": vk = 0x20; return true;
                case "ENTER":
                case "RETURN": vk = 0x0D; return true;
                case "TAB": vk = 0x09; return true;
                case "BACKSPACE": vk = 0x08; return true;
                case "F1": vk = 0x70; return true;
                case "F2": vk = 0x71; return true;
                case "F3": vk = 0x72; return true;
                case "F4": vk = 0x73; return true;
                case "F5": vk = 0x74; return true;
                case "F6": vk = 0x75; return true;
                case "F7": vk = 0x76; return true;
                case "F8": vk = 0x77; return true;
                case "F9": vk = 0x78; return true;
                case "F10": vk = 0x79; return true;
                case "F11": vk = 0x7A; return true;
                case "F12": vk = 0x7B; return true;
                case "F13": vk = 0x7C; return true;
                case "F14": vk = 0x7D; return true;
                case "F15": vk = 0x7E; return true;
                case "F16": vk = 0x7F; return true;
                case "F17": vk = 0x80; return true;
                case "F18": vk = 0x81; return true;
                case "F19": vk = 0x82; return true;
                case "F20": vk = 0x83; return true;
                case "F21": vk = 0x84; return true;
                case "F22": vk = 0x85; return true;
                case "F23": vk = 0x86; return true;
                case "F24": vk = 0x87; return true;
                case "NUMPAD0": vk = 0x60; return true;
                case "NUMPAD1": vk = 0x61; return true;
                case "NUMPAD2": vk = 0x62; return true;
                case "NUMPAD3": vk = 0x63; return true;
                case "NUMPAD4": vk = 0x64; return true;
                case "NUMPAD5": vk = 0x65; return true;
                case "NUMPAD6": vk = 0x66; return true;
                case "NUMPAD7": vk = 0x67; return true;
                case "NUMPAD8": vk = 0x68; return true;
                case "NUMPAD9": vk = 0x69; return true;
                case "MULTIPLY": vk = 0x6A; return true;
                case "ADD": vk = 0x6B; return true;
                case "SUBTRACT": vk = 0x6D; return true;
                case "DECIMAL": vk = 0x6E; return true;
                case "DIVIDE": vk = 0x6F; return true;
                case "CAPS_LOCK":
                case "CAPSLOCK": vk = 0x14; return true;
                case "NUM_LOCK":
                case "NUMLOCK": vk = 0x90; return true;
                case "SCROLL_LOCK":
                case "SCROLLLOCK": vk = 0x91; return true;
                case "PRINT_SCREEN":
                case "PRINTSCREEN":
                case "SNAPSHOT": vk = 0x2C; return true;
                case "PAUSE": vk = 0x13; return true;
                case "APPS":
                case "CONTEXTMENU": vk = 0x5D; return true;
                case "OEM_1":
                case "SEMICOLON": vk = 0xBA; return true;
                case "OEM_PLUS":
                case "EQUAL": vk = 0xBB; return true;
                case "OEM_COMMA":
                case "COMMA": vk = 0xBC; return true;
                case "OEM_MINUS":
                case "MINUS": vk = 0xBD; return true;
                case "OEM_PERIOD":
                case "PERIOD": vk = 0xBE; return true;
                case "OEM_2":
                case "SLASH": vk = 0xBF; return true;
                case "OEM_3":
                case "BACKQUOTE": vk = 0xC0; return true;
                case "OEM_4":
                case "BRACKETLEFT": vk = 0xDB; return true;
                case "OEM_5":
                case "BACKSLASH": vk = 0xDC; return true;
                case "OEM_6":
                case "BRACKETRIGHT": vk = 0xDD; return true;
                case "OEM_7":
                case "QUOTE": vk = 0xDE; return true;
                case "MEDIA_PLAY_PAUSE": vk = 0xB3; return true;
                case "MEDIA_NEXT": vk = 0xB0; return true;
                case "MEDIA_PREV": vk = 0xB1; return true;
                case "MEDIA_STOP": vk = 0xB2; return true;
                case "VOLUME_UP": vk = 0xAF; return true;
                case "VOLUME_DOWN": vk = 0xAE; return true;
                case "VOLUME_MUTE": vk = 0xAD; return true;
                case "CTRL":
                case "CONTROL": vk = 0x11; return true;
                case "SHIFT": vk = 0x10; return true;
                case "ALT": vk = 0x12; return true;
                case "WIN":
                case "META":
                case "SUPER": vk = 0x5B; return true;
                default:
                    if (t.StartsWith("VK_0X") && t.Length == 7)
                    {
                        ushort parsed;
                        if (ushort.TryParse(t.Substring(5), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out parsed) && parsed >= 0x01 && parsed <= 0xFE)
                        {
                            vk = parsed;
                            return true;
                        }
                    }
                    if (t.Length == 1)
                    {
                        char c = t[0];
                        if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))
                        {
                            vk = (ushort)c;
                            return true;
                        }
                    }
                    return false;
            }
        }

        private static INPUT MakeKeyInput(ushort vk, bool keyUp)
        {
            uint flags = 0;
            if (IsExtendedKey(vk)) flags |= KEYEVENTF_EXTENDEDKEY;
            if (keyUp) flags |= KEYEVENTF_KEYUP;
            return new INPUT
            {
                type = INPUT_KEYBOARD,
                U = new InputUnion
                {
                    ki = new KEYBDINPUT
                    {
                        wVk = vk,
                        wScan = 0,
                        dwFlags = flags,
                        time = 0,
                        dwExtraInfo = IntPtr.Zero
                    }
                }
            };
        }

        private static INPUT MakeWheelInput(int delta)
        {
            return new INPUT
            {
                type = INPUT_MOUSE,
                U = new InputUnion
                {
                    mi = new MOUSEINPUT
                    {
                        dx = 0,
                        dy = 0,
                        mouseData = unchecked((uint)delta),
                        dwFlags = MOUSEEVENTF_WHEEL,
                        time = 0,
                        dwExtraInfo = IntPtr.Zero
                    }
                }
            };
        }

        private static bool ExecuteSendInput(string spec, out string error)
        {
            error = "";
            if (string.IsNullOrWhiteSpace(spec))
            {
                error = "Empty input spec";
                return false;
            }
            string s = spec.Trim();
            int cbSize = Marshal.SizeOf(typeof(INPUT));

            if (s.StartsWith("WHEEL:", StringComparison.OrdinalIgnoreCase))
            {
                string rawDelta = s.Substring(6).Trim();
                int delta;
                if (!int.TryParse(rawDelta, NumberStyles.Integer, CultureInfo.InvariantCulture, out delta) || delta == 0)
                {
                    error = "Invalid WHEEL delta: " + rawDelta;
                    return false;
                }
                var arr = new[] { MakeWheelInput(delta) };
                uint sent = SendInput((uint)arr.Length, arr, cbSize);
                if (sent != arr.Length)
                {
                    error = "SendInput wheel failed (win32=" + Marshal.GetLastWin32Error() + ")";
                    return false;
                }
                return true;
            }

            if (s.StartsWith("KEY:", StringComparison.OrdinalIgnoreCase))
            {
                string combo = s.Substring(4).Trim();
                string[] parts = combo.Split(new[] { '+' }, StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length == 0)
                {
                    error = "Empty KEY combo";
                    return false;
                }
                var vks = new List<ushort>();
                for (int i = 0; i < parts.Length && vks.Count < 6; i++)
                {
                    string tok = parts[i].Trim().ToUpperInvariant();
                    ushort vk;
                    if (!TryResolveKeyToken(tok, out vk))
                    {
                        error = "Unknown key token: " + parts[i];
                        return false;
                    }
                    if (!vks.Contains(vk)) vks.Add(vk);
                }
                if (vks.Count == 0)
                {
                    error = "Empty KEY combo";
                    return false;
                }
                var inputs = new List<INPUT>();
                for (int i = 0; i < vks.Count; i++) inputs.Add(MakeKeyInput(vks[i], false));
                for (int i = vks.Count - 1; i >= 0; i--) inputs.Add(MakeKeyInput(vks[i], true));

                var arr = inputs.ToArray();
                uint sent = SendInput((uint)arr.Length, arr, cbSize);
                if (sent != arr.Length)
                {
                    error = "SendInput key failed (sent=" + sent + "/" + arr.Length + ", win32=" + Marshal.GetLastWin32Error() + ")";
                    return false;
                }
                return true;
            }

            error = "Unsupported input spec: " + s;
            return false;
        }

        private static void EmitRawNotify(Guid svcUuid, Guid charUuid, byte[] data)
        {
            if (data == null || data.Length == 0) return;
            string hex = BitConverter.ToString(data).Replace("-", "");
            Emit("{\"event\":\"raw-notify\",\"svc\":" + JsonStr(svcUuid.ToString().ToLowerInvariant()) +
                 ",\"char\":" + JsonStr(charUuid.ToString().ToLowerInvariant()) +
                 ",\"hex\":" + JsonStr(hex) +
                 ",\"len\":" + data.Length.ToString(CultureInfo.InvariantCulture) + "}");
        }

        private static int RunScan(int timeoutMs, bool includeAll)
        {
            timeoutMs = Math.Max(1000, Math.Min(30000, timeoutMs));
            var found = new Dictionary<ulong, ScanEntry>();
            var gate = new object();
            BluetoothLEAdvertisementWatcher watcher = null;

            try
            {
                watcher = new BluetoothLEAdvertisementWatcher();
                watcher.ScanningMode = BluetoothLEScanningMode.Active;
                watcher.Received += (sender, args) =>
                {
                    try
                    {
                        string localName = args.Advertisement.LocalName ?? "";
                        string lowerName = localName.ToLowerInvariant();
                        bool nameIsStylus = lowerName.Contains("pencil") || lowerName.Contains("stylus");
                        bool hasVivoMfg = false;
                        ushort mfgId = 0;
                        string mfgHex = "";
                        bool mfgIsStylus = false;

                        foreach (var md in args.Advertisement.ManufacturerData)
                        {
                            if (md.CompanyId == VIVO_COMPANY_ID)
                            {
                                hasVivoMfg = true;
                                mfgId = md.CompanyId;
                                byte[] data = ReadBuffer(md.Data);
                                mfgHex = BitConverter.ToString(data).Replace("-", "");
                                if (mfgHex.StartsWith("03000001", StringComparison.OrdinalIgnoreCase))
                                {
                                    mfgIsStylus = true;
                                }
                                break;
                            }
                        }

                        if (!includeAll && !nameIsStylus && !hasVivoMfg) return;
                        if (includeAll && !nameIsStylus && !hasVivoMfg && string.IsNullOrWhiteSpace(localName)) return;

                        ulong addr = args.BluetoothAddress;
                        lock (gate)
                        {
                            ScanEntry entry;
                            if (!found.TryGetValue(addr, out entry))
                            {
                                entry = new ScanEntry
                                {
                                    Address = addr,
                                    Mac = FormatMac(addr),
                                    Name = localName,
                                    Rssi = args.RawSignalStrengthInDBm,
                                    MfgId = mfgId,
                                    MfgHex = mfgHex,
                                    IsLikelyStylus = nameIsStylus || mfgIsStylus
                                };
                                found[addr] = entry;
                            }
                            else
                            {
                                if (!string.IsNullOrEmpty(localName)) entry.Name = localName;
                                if (args.RawSignalStrengthInDBm > entry.Rssi) entry.Rssi = args.RawSignalStrengthInDBm;
                                if (hasVivoMfg)
                                {
                                    entry.MfgId = mfgId;
                                    if (!string.IsNullOrEmpty(mfgHex)) entry.MfgHex = mfgHex;
                                }
                                if (nameIsStylus || mfgIsStylus) entry.IsLikelyStylus = true;
                            }
                        }
                    }
                    catch { }
                };

                watcher.Start();
                Thread.Sleep(timeoutMs);
            }
            catch (Exception ex)
            {
                EmitError("BLE scan failed: " + ex.Message, "scan-failed");
                return 1;
            }
            finally
            {
                try { if (watcher != null) watcher.Stop(); } catch { }
            }

            List<ScanEntry> list;
            lock (gate)
            {
                var ordered = found.Values
                    .OrderByDescending(e => e.IsLikelyStylus)
                    .ThenByDescending(e => !string.IsNullOrWhiteSpace(e.Name))
                    .ThenByDescending(e => e.Rssi);
                list = (includeAll ? ordered.Take(30) : ordered).ToList();
            }

            var sb = new StringBuilder();
            sb.Append("{\"event\":\"scan-result\",\"devices\":[");
            for (int i = 0; i < list.Count; i++)
            {
                if (i > 0) sb.Append(',');
                var e = list[i];
                sb.Append('{')
                    .Append("\"mac\":").Append(JsonStr(e.Mac)).Append(',')
                    .Append("\"name\":").Append(JsonStr(string.IsNullOrEmpty(e.Name) ? (e.IsLikelyStylus ? "vivo/iQOO 手写笔" : "vivo BLE 设备") : e.Name)).Append(',')
                    .Append("\"rssi\":").Append(e.Rssi.ToString(CultureInfo.InvariantCulture)).Append(',')
                    .Append("\"mfgId\":").Append(e.MfgId.ToString(CultureInfo.InvariantCulture)).Append(',')
                    .Append("\"mfgHex\":").Append(JsonStr(e.MfgHex ?? "")).Append(',')
                    .Append("\"isLikelyStylus\":").Append(e.IsLikelyStylus ? "true" : "false")
                    .Append('}');
            }
            sb.Append("]}");
            Emit(sb.ToString());
            return 0;
        }

        private static async Task<int> RunConnectAsync(string macRaw)
        {
            ulong addr;
            if (!TryParseMac(macRaw, out addr))
            {
                EmitError("Invalid MAC address: " + macRaw, "bad-mac");
                return 1;
            }

            BluetoothLEDevice dev = null;
            var services = new List<GattDeviceService>();
            var heldChars = new List<GattCharacteristic>();
            var allNotifiableChars = new Dictionary<Guid, Tuple<Guid, GattCharacteristic>>();
            var subscribedChars = new HashSet<Guid>();
            var extraSubscribedChars = new HashSet<Guid>();
            var subLock = new object();
            var valueChangedHandlers = new List<Tuple<GattCharacteristic, TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs>>>();
            TypedEventHandler<BluetoothLEDevice, object> devStatusHandler = null;
            Task fgTask = null;
            bool learnMode = false;
            bool imuEnabled = false;
            bool fgWatchEnabled = false;
            string lastFgKey = "";
            GattCharacteristic batteryChar = null;
            GattCharacteristic ctrlChar = null;
            var stopEvent = new ManualResetEventSlim(false);
            string disconnectReason = "local";

            Action<GattCharacteristic, TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs>> trackHandler = (ch, h) =>
            {
                lock (subLock)
                {
                    valueChangedHandlers.Add(Tuple.Create(ch, h));
                }
            };
            Action<GattCharacteristic, TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs>> untrackHandler = (ch, h) =>
            {
                try { ch.ValueChanged -= h; } catch { }
                lock (subLock)
                {
                    valueChangedHandlers.RemoveAll(t => object.ReferenceEquals(t.Item1, ch) && object.ReferenceEquals(t.Item2, h));
                }
            };
            Func<bool> getLearnMode = () => { lock (subLock) { return learnMode; } };
            Action<bool> setLearnMode = (v) => { lock (subLock) { learnMode = v; } };
            Func<bool> getImuEnabled = () => { lock (subLock) { return imuEnabled; } };
            Action<bool> setImuEnabled = (v) => { lock (subLock) { imuEnabled = v; } };
            Func<bool> getFgWatchEnabled = () => { lock (subLock) { return fgWatchEnabled; } };
            Action<bool> setFgWatchEnabled = (v) => { lock (subLock) { fgWatchEnabled = v; } };
            Func<string> getLastFgKey = () => { lock (subLock) { return lastFgKey; } };
            Action<string> setLastFgKey = (v) => { lock (subLock) { lastFgKey = v; } };
            Action<string> setDisconnectReason = (v) => { lock (subLock) { disconnectReason = v; } };
            Func<string> getDisconnectReason = () => { lock (subLock) { return disconnectReason; } };

            Func<Guid, Task<bool>> subscribeExtraCharAsync = async (targetGuid) =>
            {
                Tuple<Guid, GattCharacteristic> pair;
                lock (subLock)
                {
                    if (!allNotifiableChars.TryGetValue(targetGuid, out pair)) return false;
                    if (subscribedChars.Contains(targetGuid)) return true;
                }
                var svcGuid = pair.Item1;
                var ch = pair.Item2;
                var props = ch.CharacteristicProperties;
                GattClientCharacteristicConfigurationDescriptorValue cccd;
                if (props.HasFlag(GattCharacteristicProperties.Notify))
                    cccd = GattClientCharacteristicConfigurationDescriptorValue.Notify;
                else if (props.HasFlag(GattCharacteristicProperties.Indicate))
                    cccd = GattClientCharacteristicConfigurationDescriptorValue.Indicate;
                else
                    return false;

                TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> handler = (s, e) =>
                {
                    var b = ReadBuffer(e.CharacteristicValue);
                    EmitRawNotify(svcGuid, targetGuid, b);
                };
                try
                {
                    ch.ValueChanged += handler;
                    var st = await AwaitOp(ch.WriteClientCharacteristicConfigurationDescriptorAsync(cccd));
                    if (st != GattCommunicationStatus.Success)
                    {
                        try { ch.ValueChanged -= handler; } catch { }
                        return false;
                    }
                    lock (subLock)
                    {
                        subscribedChars.Add(targetGuid);
                        extraSubscribedChars.Add(targetGuid);
                        heldChars.Add(ch);
                        valueChangedHandlers.Add(Tuple.Create(ch, handler));
                    }
                    return true;
                }
                catch
                {
                    try { ch.ValueChanged -= handler; } catch { }
                    return false;
                }
            };

            try
            {
                dev = await AwaitOp(BluetoothLEDevice.FromBluetoothAddressAsync(addr));
                if (dev == null)
                {
                    EmitError("未找到手写笔 BLE 设备（请确认笔已唤醒并远离平板蓝牙）", "device-not-found");
                    return 2;
                }

                devStatusHandler = (sender, args) =>
                {
                    if (sender.ConnectionStatus == BluetoothConnectionStatus.Disconnected)
                    {
                        setDisconnectReason("connection-lost");
                        stopEvent.Set();
                    }
                };
                dev.ConnectionStatusChanged += devStatusHandler;

                var svcRes = await AwaitOp(dev.GetGattServicesAsync(BluetoothCacheMode.Uncached));
                if (svcRes.Status != GattCommunicationStatus.Success || svcRes.Services.Count == 0)
                {
                    EmitError("GATT 服务发现失败: " + svcRes.Status, "gatt-failed");
                    return 3;
                }

                string model = "";
                string serial = "";
                string firmwareVersion = "";
                string hardwareVersion = "";
                string manufacturer = "";
                int batteryLevel = -1;
                bool? charging = null;
                bool hasImuService = false;
                bool hasPressureChar = false;
                GattCharacteristic imuChar = null;
                bool imuSubscribed = false;

                var telemetryRe = new Regex(@"c:(\d+),v:(\d+),t:(-?\d+)", RegexOptions.CultureInvariant);

                foreach (var svc in svcRes.Services)
                {
                    services.Add(svc);
                    Guid su = svc.Uuid;

                    if (su == SVC_IMU)
                    {
                        hasImuService = true;
                        try
                        {
                            var imuChRes = await AwaitOp(svc.GetCharacteristicsAsync(BluetoothCacheMode.Uncached));
                            if (imuChRes.Status == GattCommunicationStatus.Success)
                            {
                                foreach (var ich in imuChRes.Characteristics)
                                {
                                    if (ich.Uuid == CHAR_IMU_DATA)
                                    {
                                        imuChar = ich;
                                        break;
                                    }
                                }
                            }
                        }
                        catch { }
                        continue;
                    }

                    GattCharacteristicsResult chRes;
                    try
                    {
                        chRes = await AwaitOp(svc.GetCharacteristicsAsync(BluetoothCacheMode.Uncached));
                    }
                    catch
                    {
                        continue;
                    }
                    if (chRes.Status != GattCommunicationStatus.Success) continue;

                    bool isKnownSvc = (su == SVC_DEVICE_INFO || su == SVC_BATTERY || su == SVC_VIVO_PEN || su == SVC_NORDIC_UART);

                    foreach (var ch in chRes.Characteristics)
                    {
                        Guid cu = ch.Uuid;
                        bool canSub = ch.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify) ||
                                      ch.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Indicate);
                        if (canSub)
                        {
                            lock (subLock)
                            {
                                allNotifiableChars[cu] = Tuple.Create(su, ch);
                            }
                        }
                        if (!isKnownSvc) continue;
                        if (su == SVC_DEVICE_INFO)
                        {
                            if (cu == CHAR_MODEL) model = await ReadAsciiCharAsync(ch);
                            else if (cu == CHAR_SERIAL) serial = await ReadAsciiCharAsync(ch);
                            else if (cu == CHAR_FIRMWARE) firmwareVersion = await ReadAsciiCharAsync(ch);
                            else if (cu == CHAR_HARDWARE) hardwareVersion = await ReadAsciiCharAsync(ch);
                            else if (cu == CHAR_MANUFACTURER) manufacturer = await ReadAsciiCharAsync(ch);
                            continue;
                        }

                        if (su == SVC_BATTERY && cu == CHAR_BATTERY_LEVEL)
                        {
                            batteryChar = ch;
                            try
                            {
                                var r = await AwaitOp(ch.ReadValueAsync(BluetoothCacheMode.Uncached));
                                if (r.Status == GattCommunicationStatus.Success)
                                {
                                    var b = ReadBuffer(r.Value);
                                    if (b.Length >= 1) batteryLevel = b[0];
                                }
                            }
                            catch { }
                            if (ch.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify))
                            {
                                TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> batHandler = (s, e) =>
                                {
                                    var b = ReadBuffer(e.CharacteristicValue);
                                    if (b.Length >= 1)
                                    {
                                        Emit("{\"event\":\"battery\",\"level\":" + b[0].ToString(CultureInfo.InvariantCulture) + "}");
                                    }
                                };
                                ch.ValueChanged += batHandler;
                                trackHandler(ch, batHandler);
                                try
                                {
                                    var bst = await AwaitOp(ch.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify));
                                    if (bst == GattCommunicationStatus.Success)
                                    {
                                        lock (subLock) { heldChars.Add(ch); }
                                    }
                                    else
                                    {
                                        untrackHandler(ch, batHandler);
                                    }
                                }
                                catch
                                {
                                    untrackHandler(ch, batHandler);
                                }
                            }
                            continue;
                        }

                        if (su == SVC_VIVO_PEN)
                        {
                            if (cu == CHAR_VIVO_CTRL)
                            {
                                ctrlChar = ch;
                                if (ch.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify))
                                {
                                    TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> ctrlHandler = (s, e) =>
                                    {
                                        var b = ReadBuffer(e.CharacteristicValue);
                                        if (getLearnMode()) EmitRawNotify(su, cu, b);
                                        if (b.Length == 4 && b[0] == 0x55 && b[1] == 0x04 && b[2] == 0x01)
                                        {
                                            int st = b[3];
                                            Emit("{\"event\":\"charge\",\"state\":" + st.ToString(CultureInfo.InvariantCulture) + ",\"charging\":" + (st != 0 ? "true" : "false") + "}");
                                        }
                                        else if (b.Length == 6 && b[0] == 0x55 && b[1] == 0x06 && b[2] == 0x02)
                                        {
                                            string fw = string.Format(CultureInfo.InvariantCulture, "{0}.{1}.{2}", b[3], b[4], b[5]);
                                            Emit("{\"event\":\"firmware\",\"firmwareVersion\":" + JsonStr(fw) + "}");
                                        }
                                    };
                                    ch.ValueChanged += ctrlHandler;
                                    trackHandler(ch, ctrlHandler);
                                    try
                                    {
                                        var cst = await AwaitOp(ch.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify));
                                        if (cst == GattCommunicationStatus.Success)
                                        {
                                            lock (subLock) { subscribedChars.Add(cu); heldChars.Add(ch); }
                                        }
                                        else
                                        {
                                            untrackHandler(ch, ctrlHandler);
                                        }
                                    }
                                    catch { untrackHandler(ch, ctrlHandler); }
                                }
                            }
                            else if (cu == CHAR_VIVO_CHARGE)
                            {
                                if (ch.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify))
                                {
                                    TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> chgHandler = (s, e) =>
                                    {
                                        var b = ReadBuffer(e.CharacteristicValue);
                                        if (getLearnMode()) EmitRawNotify(su, cu, b);
                                        if (b.Length >= 1)
                                        {
                                            int st = b[0];
                                            Emit("{\"event\":\"charge\",\"state\":" + st.ToString(CultureInfo.InvariantCulture) + ",\"charging\":" + (st != 0 ? "true" : "false") + "}");
                                        }
                                    };
                                    ch.ValueChanged += chgHandler;
                                    trackHandler(ch, chgHandler);
                                    try
                                    {
                                        var chst = await AwaitOp(ch.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify));
                                        if (chst == GattCommunicationStatus.Success)
                                        {
                                            lock (subLock) { subscribedChars.Add(cu); heldChars.Add(ch); }
                                        }
                                        else
                                        {
                                            untrackHandler(ch, chgHandler);
                                        }
                                    }
                                    catch { untrackHandler(ch, chgHandler); }
                                }
                            }
                            else if (cu == CHAR_VIVO_BUTTON)
                            {
                                if (ch.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify))
                                {
                                    TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> btnHandler = (s, e) =>
                                    {
                                        var b = ReadBuffer(e.CharacteristicValue);
                                        if (getLearnMode()) EmitRawNotify(su, cu, b);
                                        if (b.Length >= 1)
                                        {
                                            int code = b[0];
                                            Emit("{\"event\":\"button\",\"code\":" + code.ToString(CultureInfo.InvariantCulture) + ",\"hex\":" + JsonStr(code.ToString("X2", CultureInfo.InvariantCulture)) + "}");
                                        }
                                    };
                                    ch.ValueChanged += btnHandler;
                                    trackHandler(ch, btnHandler);
                                    try
                                    {
                                        var bst = await AwaitOp(ch.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify));
                                        if (bst == GattCommunicationStatus.Success)
                                        {
                                            lock (subLock) { subscribedChars.Add(cu); heldChars.Add(ch); }
                                        }
                                        else
                                        {
                                            untrackHandler(ch, btnHandler);
                                        }
                                    }
                                    catch { untrackHandler(ch, btnHandler); }
                                }
                            }
                            else if (cu == CHAR_VIVO_PRESSURE)
                            {
                                hasPressureChar = true;
                                if (ch.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify))
                                {
                                    TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> prsHandler = (s, e) =>
                                    {
                                        var b = ReadBuffer(e.CharacteristicValue);
                                        if (getLearnMode()) EmitRawNotify(su, cu, b);
                                        if (b.Length >= 1)
                                        {
                                            int code = b[0];
                                            Emit("{\"event\":\"pressure\",\"code\":" + code.ToString(CultureInfo.InvariantCulture) + ",\"hex\":" + JsonStr(code.ToString("X2", CultureInfo.InvariantCulture)) + "}");
                                        }
                                    };
                                    ch.ValueChanged += prsHandler;
                                    trackHandler(ch, prsHandler);
                                    try
                                    {
                                        var pst = await AwaitOp(ch.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify));
                                        if (pst == GattCommunicationStatus.Success)
                                        {
                                            lock (subLock) { subscribedChars.Add(cu); heldChars.Add(ch); }
                                        }
                                        else
                                        {
                                            untrackHandler(ch, prsHandler);
                                        }
                                    }
                                    catch { untrackHandler(ch, prsHandler); }
                                }
                            }
                            else if (cu == CHAR_VIVO_SHAKE)
                            {
                                if (ch.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify))
                                {
                                    TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> shkHandler = (s, e) =>
                                    {
                                        var b = ReadBuffer(e.CharacteristicValue);
                                        if (getLearnMode()) EmitRawNotify(su, cu, b);
                                        if (b.Length >= 1)
                                        {
                                            int code = b[0];
                                            Emit("{\"event\":\"shake\",\"code\":" + code.ToString(CultureInfo.InvariantCulture) + ",\"moving\":" + (code == 0x21 ? "true" : "false") + "}");
                                        }
                                    };
                                    ch.ValueChanged += shkHandler;
                                    trackHandler(ch, shkHandler);
                                    try
                                    {
                                        var sst = await AwaitOp(ch.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify));
                                        if (sst == GattCommunicationStatus.Success)
                                        {
                                            lock (subLock) { subscribedChars.Add(cu); heldChars.Add(ch); }
                                        }
                                        else
                                        {
                                            untrackHandler(ch, shkHandler);
                                        }
                                    }
                                    catch { untrackHandler(ch, shkHandler); }
                                }
                            }
                            continue;
                        }

                        if (su == SVC_NORDIC_UART && cu == CHAR_UART_TX)
                        {
                            if (ch.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify))
                            {
                                TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> uartHandler = (s, e) =>
                                {
                                    var b = ReadBuffer(e.CharacteristicValue);
                                    if (b.Length == 0) return;
                                    string text = Encoding.ASCII.GetString(b).Trim();
                                    var m = telemetryRe.Match(text);
                                    if (m.Success)
                                    {
                                        Emit("{\"event\":\"telemetry\",\"battery\":" + m.Groups[1].Value + ",\"voltageMv\":" + m.Groups[2].Value + ",\"tempC\":" + m.Groups[3].Value + "}");
                                    }
                                };
                                ch.ValueChanged += uartHandler;
                                trackHandler(ch, uartHandler);
                                try
                                {
                                    var ust = await AwaitOp(ch.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify));
                                    if (ust == GattCommunicationStatus.Success)
                                    {
                                        lock (subLock) { heldChars.Add(ch); }
                                    }
                                    else
                                    {
                                        untrackHandler(ch, uartHandler);
                                    }
                                }
                                catch { untrackHandler(ch, uartHandler); }
                            }
                        }
                    }
                }

                string devName = !string.IsNullOrEmpty(model) ? model : (dev.Name ?? "");
                var sb = new StringBuilder();
                sb.Append("{\"event\":\"connected\"")
                    .Append(",\"mac\":").Append(JsonStr(FormatMac(addr)))
                    .Append(",\"name\":").Append(JsonStr(devName))
                    .Append(",\"model\":").Append(JsonStr(model))
                    .Append(",\"serial\":").Append(JsonStr(serial))
                    .Append(",\"firmwareVersion\":").Append(JsonStr(firmwareVersion))
                    .Append(",\"hardwareVersion\":").Append(JsonStr(hardwareVersion))
                    .Append(",\"manufacturer\":").Append(JsonStr(manufacturer))
                    .Append(",\"batteryLevel\":").Append(batteryLevel >= 0 ? batteryLevel.ToString(CultureInfo.InvariantCulture) : "null")
                    .Append(",\"charging\":").Append(charging.HasValue ? (charging.Value ? "true" : "false") : "null")
                    .Append(",\"hasImuService\":").Append(hasImuService ? "true" : "false")
                    .Append(",\"hasPressureChar\":").Append(hasPressureChar ? "true" : "false")
                    .Append('}');
                Emit(sb.ToString());

                // Background foreground-app watcher (only emits when FG_WATCH ON)
                fgTask = Task.Run(() =>
                {
                    while (!stopEvent.IsSet)
                    {
                        if (getFgWatchEnabled())
                        {
                            string pn, tt;
                            GetForegroundAppInfo(out pn, out tt);
                            string key = (pn ?? "").ToLowerInvariant();
                            if (!string.IsNullOrEmpty(key) && key != getLastFgKey())
                            {
                                setLastFgKey(key);
                                Emit("{\"event\":\"fg-app\",\"process\":" + JsonStr(pn) + ",\"title\":" + JsonStr(tt) + "}");
                            }
                        }
                        stopEvent.Wait(450);
                    }
                });

                // Query initial charge state and firmware version (avoid 55 04 30 00 / 55 04 16 01 which return EE-03 on Air/2s)
                if (ctrlChar != null)
                {
                    try { await AwaitOp(ctrlChar.WriteValueAsync(ToBuffer(0x55, 0x03, 0x01))); } catch { }
                    try { await AwaitOp(ctrlChar.WriteValueAsync(ToBuffer(0x55, 0x03, 0x02))); } catch { }
                }

                var stdinTask = Task.Run(() =>
                {
                    try
                    {
                        string line;
                        while (!stopEvent.IsSet && (line = Console.In.ReadLine()) != null)
                        {
                            string cmd = line.Trim();
                            if (cmd.Length == 0) continue;
                            if (cmd.Equals("CLOSE", StringComparison.OrdinalIgnoreCase))
                            {
                                setDisconnectReason("local");
                                stopEvent.Set();
                                break;
                            }
                            if (cmd.Equals("PING", StringComparison.OrdinalIgnoreCase))
                            {
                                Emit("{\"event\":\"pong\"}");
                                continue;
                            }
                            if (cmd.Equals("LEARN ON", StringComparison.OrdinalIgnoreCase))
                            {
                                setLearnMode(true);
                                var candidateGuids = new List<Guid>();
                                lock (subLock)
                                {
                                    foreach (var kv in allNotifiableChars)
                                    {
                                        Guid cg = kv.Key;
                                        if (cg == CHAR_BATTERY_LEVEL || cg == CHAR_UART_TX) continue;
                                        candidateGuids.Add(cg);
                                    }
                                }
                                foreach (var cg in candidateGuids)
                                {
                                    bool already;
                                    lock (subLock) { already = subscribedChars.Contains(cg); }
                                    if (!already)
                                    {
                                        subscribeExtraCharAsync(cg).GetAwaiter().GetResult();
                                    }
                                }
                                var subList = new List<string>();
                                lock (subLock)
                                {
                                    foreach (var g in subscribedChars)
                                    {
                                        if (g == CHAR_BATTERY_LEVEL || g == CHAR_UART_TX) continue;
                                        subList.Add(JsonStr(g.ToString().ToLowerInvariant()));
                                    }
                                }
                                Emit("{\"event\":\"learn-state\",\"active\":true,\"subscribedCount\":" + subList.Count.ToString(CultureInfo.InvariantCulture) + ",\"chars\":[" + string.Join(",", subList) + "]}");
                                continue;
                            }
                            if (cmd.Equals("LEARN OFF", StringComparison.OrdinalIgnoreCase))
                            {
                                setLearnMode(false);
                                Emit("{\"event\":\"learn-state\",\"active\":false}");
                                continue;
                            }
                            if (cmd.Equals("FG_WATCH ON", StringComparison.OrdinalIgnoreCase))
                            {
                                setFgWatchEnabled(true);
                                setLastFgKey("");
                                string pn, tt;
                                GetForegroundAppInfo(out pn, out tt);
                                if (!string.IsNullOrEmpty(pn))
                                {
                                    setLastFgKey(pn.ToLowerInvariant());
                                    Emit("{\"event\":\"fg-app\",\"process\":" + JsonStr(pn) + ",\"title\":" + JsonStr(tt) + "}");
                                }
                                continue;
                            }
                            if (cmd.Equals("FG_WATCH OFF", StringComparison.OrdinalIgnoreCase))
                            {
                                setFgWatchEnabled(false);
                                continue;
                            }
                            if (cmd.Equals("IMU ON", StringComparison.OrdinalIgnoreCase))
                            {
                                bool ok = false;
                                if (imuChar != null)
                                {
                                    if (!imuSubscribed && imuChar.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify))
                                    {
                                        TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs> imuHandler = (s, e) =>
                                        {
                                            if (!getImuEnabled()) return;
                                            var b = ReadBuffer(e.CharacteristicValue);
                                            if (b.Length == 3 && b[0] == 0x01)
                                            {
                                                int dx = (sbyte)b[1];
                                                int dy = (sbyte)b[2];
                                                Emit("{\"event\":\"imu\",\"dx\":" + dx.ToString(CultureInfo.InvariantCulture) + ",\"dy\":" + dy.ToString(CultureInfo.InvariantCulture) + "}");
                                            }
                                            else if (b.Length == 2 && b[0] == 0x00)
                                            {
                                                Emit("{\"event\":\"imu-state\",\"state\":" + b[1].ToString(CultureInfo.InvariantCulture) + "}");
                                            }
                                        };
                                        imuChar.ValueChanged += imuHandler;
                                        trackHandler(imuChar, imuHandler);
                                        try
                                        {
                                            var ist = AwaitOp(imuChar.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify)).GetAwaiter().GetResult();
                                            if (ist == GattCommunicationStatus.Success)
                                            {
                                                imuSubscribed = true;
                                                lock (subLock) { heldChars.Add(imuChar); }
                                            }
                                            else
                                            {
                                                untrackHandler(imuChar, imuHandler);
                                            }
                                        }
                                        catch { untrackHandler(imuChar, imuHandler); }
                                    }
                                    if (imuSubscribed)
                                    {
                                        setImuEnabled(true);
                                        ok = true;
                                    }
                                }
                                Emit("{\"event\":\"hw-ok\",\"cmd\":\"imu\",\"value\":" + (ok ? "1" : "0") + "}");
                                continue;
                            }
                            if (cmd.Equals("IMU OFF", StringComparison.OrdinalIgnoreCase))
                            {
                                setImuEnabled(false);
                                Emit("{\"event\":\"hw-ok\",\"cmd\":\"imu\",\"value\":0}");
                                continue;
                            }
                            if (cmd.StartsWith("SET_MOTOR ", StringComparison.OrdinalIgnoreCase))
                            {
                                int mode;
                                if (ctrlChar != null && int.TryParse(cmd.Substring(10).Trim(), out mode) && mode >= 0 && mode <= 2)
                                {
                                    try
                                    {
                                        AwaitOp(ctrlChar.WriteValueAsync(ToBuffer(0x55, 0x04, 0x0A, (byte)mode))).GetAwaiter().GetResult();
                                        Emit("{\"event\":\"hw-ok\",\"cmd\":\"motor\",\"value\":" + mode.ToString(CultureInfo.InvariantCulture) + "}");
                                    }
                                    catch (Exception ex) { EmitError("SET_MOTOR failed: " + ex.Message, "hw-failed"); }
                                }
                                continue;
                            }
                            if (cmd.StartsWith("SET_PRESSURE_LEVEL ", StringComparison.OrdinalIgnoreCase))
                            {
                                int lvl;
                                if (ctrlChar != null && int.TryParse(cmd.Substring(19).Trim(), out lvl) && lvl >= 0 && lvl <= 5)
                                {
                                    try
                                    {
                                        AwaitOp(ctrlChar.WriteValueAsync(ToBuffer(0x55, 0x04, 0x19, (byte)lvl))).GetAwaiter().GetResult();
                                        Emit("{\"event\":\"hw-ok\",\"cmd\":\"pressure-level\",\"value\":" + lvl.ToString(CultureInfo.InvariantCulture) + "}");
                                    }
                                    catch (Exception ex) { EmitError("SET_PRESSURE_LEVEL failed: " + ex.Message, "hw-failed"); }
                                }
                                continue;
                            }
                            if (cmd.StartsWith("SET_VIBRATION ", StringComparison.OrdinalIgnoreCase))
                            {
                                int val;
                                if (ctrlChar != null && int.TryParse(cmd.Substring(14).Trim(), out val) && val >= 0 && val <= 160)
                                {
                                    try
                                    {
                                        AwaitOp(ctrlChar.WriteValueAsync(ToBuffer(0x55, 0x04, 0x14, (byte)val))).GetAwaiter().GetResult();
                                        Emit("{\"event\":\"hw-ok\",\"cmd\":\"vibration\",\"value\":" + val.ToString(CultureInfo.InvariantCulture) + "}");
                                    }
                                    catch (Exception ex) { EmitError("SET_VIBRATION failed: " + ex.Message, "hw-failed"); }
                                }
                                continue;
                            }
                            if (cmd.StartsWith("SUBSCRIBE ", StringComparison.OrdinalIgnoreCase))
                            {
                                string rawGuid = cmd.Substring(10).Trim();
                                Guid g;
                                bool ok = false;
                                if (Guid.TryParse(rawGuid, out g))
                                {
                                    ok = subscribeExtraCharAsync(g).GetAwaiter().GetResult();
                                }
                                Emit("{\"event\":\"subscribed\",\"char\":" + JsonStr(rawGuid.ToLowerInvariant()) + ",\"ok\":" + (ok ? "true" : "false") + "}");
                                continue;
                            }
                            if (cmd.Equals("REFRESH", StringComparison.OrdinalIgnoreCase))
                            {
                                try
                                {
                                    if (batteryChar != null)
                                    {
                                        var r = AwaitOp(batteryChar.ReadValueAsync(BluetoothCacheMode.Uncached)).GetAwaiter().GetResult();
                                        if (r.Status == GattCommunicationStatus.Success)
                                        {
                                            var b = ReadBuffer(r.Value);
                                            if (b.Length >= 1)
                                                Emit("{\"event\":\"battery\",\"level\":" + b[0].ToString(CultureInfo.InvariantCulture) + "}");
                                        }
                                    }
                                    if (ctrlChar != null)
                                    {
                                        AwaitOp(ctrlChar.WriteValueAsync(ToBuffer(0x55, 0x03, 0x01))).GetAwaiter().GetResult();
                                    }
                                }
                                catch (Exception ex)
                                {
                                    EmitError("Refresh failed: " + ex.Message, "refresh-failed");
                                }
                                continue;
                            }
                            if (cmd.StartsWith("SEND_INPUT ", StringComparison.OrdinalIgnoreCase))
                            {
                                string spec = cmd.Substring(11).Trim();
                                string err;
                                if (ExecuteSendInput(spec, out err))
                                {
                                    Emit("{\"event\":\"input-ok\",\"spec\":" + JsonStr(spec) + "}");
                                }
                                else
                                {
                                    Emit("{\"event\":\"input-err\",\"spec\":" + JsonStr(spec) + ",\"message\":" + JsonStr(err) + "}");
                                }
                                continue;
                            }
                        }
                        if (!stopEvent.IsSet)
                        {
                            setDisconnectReason("stdin-eof");
                            stopEvent.Set();
                        }
                    }
                    catch
                    {
                        setDisconnectReason("stdin-error");
                        stopEvent.Set();
                    }
                });

                stopEvent.Wait();
                Emit("{\"event\":\"disconnected\",\"reason\":" + JsonStr(getDisconnectReason()) + "}");
                return 0;
            }
            catch (Exception ex)
            {
                EmitError("BLE connect error: " + ex.Message, "connect-error");
                return 4;
            }
            finally
            {
                try { stopEvent.Set(); } catch { }
                if (fgTask != null)
                {
                    try { fgTask.Wait(700); } catch { }
                }
                if (dev != null && devStatusHandler != null)
                {
                    try { dev.ConnectionStatusChanged -= devStatusHandler; } catch { }
                }
                List<Tuple<GattCharacteristic, TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs>>> handlersCopy;
                lock (subLock)
                {
                    handlersCopy = new List<Tuple<GattCharacteristic, TypedEventHandler<GattCharacteristic, GattValueChangedEventArgs>>>(valueChangedHandlers);
                    valueChangedHandlers.Clear();
                    heldChars.Clear();
                }
                foreach (var pair in handlersCopy)
                {
                    try { pair.Item1.ValueChanged -= pair.Item2; } catch { }
                }
                foreach (var svc in services)
                {
                    try { svc.Dispose(); } catch { }
                }
                services.Clear();
                if (dev != null)
                {
                    try { dev.Dispose(); } catch { }
                }
                try { stopEvent.Dispose(); } catch { }
            }
        }

        private static int Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);

            if (args.Length == 0)
            {
                EmitError("Usage: vivo-stylus-helper <scan [ms] | connect <MAC> | send-input <spec>>", "usage");
                return 1;
            }

            string mode = args[0].Trim().ToLowerInvariant();
            if (mode == "scan")
            {
                int timeoutMs = 5000;
                bool includeAll = false;
                for (int i = 1; i < args.Length; i++)
                {
                    string a = args[i].Trim();
                    if (a.Equals("--all", StringComparison.OrdinalIgnoreCase)) includeAll = true;
                    else int.TryParse(a, out timeoutMs);
                }
                return RunScan(timeoutMs, includeAll);
            }
            if (mode == "connect")
            {
                if (args.Length < 2)
                {
                    EmitError("Missing MAC address", "usage");
                    return 1;
                }
                return RunConnectAsync(args[1]).GetAwaiter().GetResult();
            }
            if (mode == "mouse-bridge")
            {
                return RunMouseBridge();
            }
            if (mode == "send-input")
            {
                string spec = string.Join(" ", args.Skip(1));
                string err;
                if (ExecuteSendInput(spec, out err))
                {
                    Emit("{\"event\":\"input-ok\",\"spec\":" + JsonStr(spec) + "}");
                    return 0;
                }
                Emit("{\"event\":\"input-err\",\"spec\":" + JsonStr(spec) + ",\"message\":" + JsonStr(err) + "}");
                return 2;
            }

            EmitError("Unknown mode: " + mode, "usage");
            return 1;
        }
    }
}
