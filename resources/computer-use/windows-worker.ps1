# JellyBot computer-use worker for Windows.
# Protocol: one JSON request per stdin line {"id","cmd","args"}; one JSON response per stdout line.
# The first stdout line is {"ready":true,...} once the native types are loaded.
# Windows PowerShell 5.1 compiles the C# below with the in-box C# 5 compiler: keep it C# 5 compatible.

$ErrorActionPreference = 'Stop'

$source = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace JellyBotComputerUse
{
    public class WorkerException : Exception
    {
        public string Code;
        public WorkerException(string code, string message) : base(message) { Code = code; }
    }

    public static class Win32
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int X; public int Y; }

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Explicit)]
        public struct INPUTUNION
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT { public uint type; public INPUTUNION u; }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct MONITORINFOEX
        {
            public int cbSize;
            public RECT rcMonitor;
            public RECT rcWork;
            public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
            public string szDevice;
        }

        public delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdc, ref RECT rect, IntPtr data);
        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc proc, IntPtr data);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFOEX info);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScan(char ch);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
        [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr hMonitor, int type, out uint dpiX, out uint dpiY);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attribute, out int value, int size);
        [DllImport("winmm.dll")] public static extern uint timeBeginPeriod(uint period);

        [StructLayout(LayoutKind.Sequential)]
        public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }

        [StructLayout(LayoutKind.Sequential)]
        public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

        public delegate IntPtr LowLevelMouseProc(int code, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetWindowsHookEx(int hookId, LowLevelMouseProc proc, IntPtr module, uint threadId);
        [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] public static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
        [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandle(string name);
        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT point);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageTimeoutW", SetLastError = true)] public static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint msg, IntPtr wParam, string lParam, uint flags, uint timeout, out IntPtr result);
        [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int index);
        [DllImport("user32.dll", EntryPoint = "GetClassLongPtrW")] public static extern IntPtr GetClassLongPtr64(IntPtr hWnd, int index);
        [DllImport("user32.dll", EntryPoint = "GetClassLongW")] public static extern uint GetClassLong32(IntPtr hWnd, int index);
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint attach, uint attachTo, bool on);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int command);
        [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc proc, IntPtr lParam);
        [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT point, uint flags);

        public const uint INPUT_MOUSE = 0;
        public const uint INPUT_KEYBOARD = 1;
        public const uint MOUSEEVENTF_MOVE = 0x0001;
        public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        public const uint MOUSEEVENTF_LEFTUP = 0x0004;
        public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        public const uint MOUSEEVENTF_WHEEL = 0x0800;
        public const uint MOUSEEVENTF_HWHEEL = 0x1000;
        public const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
        public const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
        public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint KEYEVENTF_UNICODE = 0x0004;
    }

    public class PointerTarget
    {
        public IntPtr Hwnd;
        public IntPtr Root;
        public int Pid;
        public string ClassName;
        public string RootClass;
        public bool Desktop;
        public bool Surface;
        public bool Deaf;
    }

    public class WindowInfo
    {
        public IntPtr Hwnd;
        public int Pid;
        public string Title;
        public string ClassName;
        public Win32.RECT Rect;
        public bool Minimized;
    }

    public class AxElementSnapshot
    {
        public int Pid;
        public string Role;
        public string Name;
        public string AutomationId;
        public System.Windows.Rect Frame;
        public bool Enabled;
        public bool ProtectedField;
    }

    public class AxHandleItem
    {
        public AutomationElement Element;
        public AxElementSnapshot Snapshot;
    }

    public class AxCachedEntry
    {
        public int Id;
        public AutomationElement Element;
        public AxElementSnapshot Snapshot;
    }

    public class AxCachedTable
    {
        public string Id;
        public int Pid;
        public string WindowId;
        public DateTime CreatedAt;
        public Dictionary<int, AxCachedEntry> Entries;
    }

    public class WinFrameChangeEntry
    {
        public long Seq;
        public int X;
        public int Y;
        public int Width;
        public int Height;
    }

    public class WinFrameFeedResult
    {
        public long Seq;
        public bool Changed;
        public int X;
        public int Y;
        public int Width;
        public int Height;
    }

    public static class WinFrameGate
    {
        private const int Cols = 256;
        private const int Rows = 160;
        private const int Threshold = 6;
        private static readonly object GateLock = new object();
        private static int deskX;
        private static int deskY;
        private static int deskW;
        private static int deskH;
        private static byte[] lastGrid;
        private static bool[] validGrid;
        private static long latestSeq;
        private static readonly List<WinFrameChangeEntry> History = new List<WinFrameChangeEntry>();

        private static void EnsureDesktopLocked()
        {
            int vx = Win32.GetSystemMetrics(76);
            int vy = Win32.GetSystemMetrics(77);
            int vw = Math.Max(1, Win32.GetSystemMetrics(78));
            int vh = Math.Max(1, Win32.GetSystemMetrics(79));
            if (lastGrid == null || vx != deskX || vy != deskY || vw != deskW || vh != deskH)
            {
                deskX = vx;
                deskY = vy;
                deskW = vw;
                deskH = vh;
                lastGrid = new byte[Cols * Rows];
                validGrid = new bool[Cols * Rows];
            }
        }

        public static long CurrentSeq()
        {
            lock (GateLock)
            {
                return latestSeq;
            }
        }

        public static WinFrameFeedResult FeedBitmap(Bitmap bmp, int rx, int ry, int rw, int rh)
        {
            WinFrameFeedResult res = new WinFrameFeedResult();
            if (bmp == null || rw <= 0 || rh <= 0)
            {
                res.Seq = CurrentSeq();
                return res;
            }

            int bw = bmp.Width;
            int bh = bmp.Height;
            if (bw <= 0 || bh <= 0)
            {
                res.Seq = CurrentSeq();
                return res;
            }

            lock (GateLock)
            {
                EnsureDesktopLocked();
                int minC = int.MaxValue, minR = int.MaxValue, maxC = -1, maxR = -1;
                BitmapData data = bmp.LockBits(new Rectangle(0, 0, bw, bh), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try
                {
                    int stride = Math.Abs(data.Stride);
                    int copyLen = Math.Min(stride, bw * 4);
                    byte[] rowBuf = new byte[copyLen];
                    long scan0 = data.Scan0.ToInt64();
                    int lastReadPy = -1;

                    for (int r = 0; r < Rows; r++)
                    {
                        int sy = deskY + (r * deskH + deskH / 2) / Rows;
                        if (sy < ry || sy >= ry + rh) continue;
                        int py = (int)((long)(sy - ry) * bh / rh);
                        if (py < 0) py = 0;
                        if (py >= bh) py = bh - 1;
                        if (py != lastReadPy)
                        {
                            Marshal.Copy(new IntPtr(scan0 + (long)py * data.Stride), rowBuf, 0, copyLen);
                            lastReadPy = py;
                        }
                        int rowBase = r * Cols;
                        for (int c = 0; c < Cols; c++)
                        {
                            int sx = deskX + (c * deskW + deskW / 2) / Cols;
                            if (sx < rx || sx >= rx + rw) continue;
                            int px = (int)((long)(sx - rx) * bw / rw);
                            if (px < 0) px = 0;
                            if (px >= bw) px = bw - 1;
                            int off = px * 4;
                            if (off + 2 >= copyLen) continue;
                            byte luma = (byte)((rowBuf[off] * 29 + rowBuf[off + 1] * 150 + rowBuf[off + 2] * 77) >> 8);
                            int idx = rowBase + c;
                            if (!validGrid[idx])
                            {
                                validGrid[idx] = true;
                                lastGrid[idx] = luma;
                                if (latestSeq == 0)
                                {
                                    if (c < minC) minC = c;
                                    if (c > maxC) maxC = c;
                                    if (r < minR) minR = r;
                                    if (r > maxR) maxR = r;
                                }
                            }
                            else if (Math.Abs((int)luma - (int)lastGrid[idx]) > Threshold)
                            {
                                lastGrid[idx] = luma;
                                if (c < minC) minC = c;
                                if (c > maxC) maxC = c;
                                if (r < minR) minR = r;
                                if (r > maxR) maxR = r;
                            }
                        }
                    }
                }
                finally
                {
                    bmp.UnlockBits(data);
                }

                if (maxC >= 0)
                {
                    double cw = (double)deskW / Cols;
                    double rhCell = (double)deskH / Rows;
                    int cx = deskX + (int)Math.Floor(minC * cw);
                    int cy = deskY + (int)Math.Floor(minR * rhCell);
                    int cWidth = Math.Max(1, (int)Math.Ceiling((maxC - minC + 1) * cw));
                    int cHeight = Math.Max(1, (int)Math.Ceiling((maxR - minR + 1) * rhCell));
                    latestSeq++;
                    WinFrameChangeEntry entry = new WinFrameChangeEntry();
                    entry.Seq = latestSeq;
                    entry.X = cx;
                    entry.Y = cy;
                    entry.Width = cWidth;
                    entry.Height = cHeight;
                    History.Add(entry);
                    if (History.Count > 64) History.RemoveRange(0, History.Count - 64);
                    res.Seq = latestSeq;
                    res.Changed = true;
                    res.X = cx;
                    res.Y = cy;
                    res.Width = cWidth;
                    res.Height = cHeight;
                }
                else
                {
                    if (latestSeq == 0) latestSeq = 1;
                    res.Seq = latestSeq;
                    res.Changed = false;
                }
                return res;
            }
        }

        public static bool HasChangeAfter(long afterSeq, bool hasRegion, int rx, int ry, int rw, int rh, out WinFrameChangeEntry hit)
        {
            hit = null;
            lock (GateLock)
            {
                for (int i = History.Count - 1; i >= 0; i--)
                {
                    WinFrameChangeEntry e = History[i];
                    if (e.Seq <= afterSeq) break;
                    if (!hasRegion || RectsIntersect(e.X, e.Y, e.Width, e.Height, rx, ry, rw, rh))
                    {
                        hit = e;
                        return true;
                    }
                }
                return false;
            }
        }

        public static bool HistoryOverflowed(long sinceSeq)
        {
            lock (GateLock)
            {
                return History.Count > 0 && sinceSeq > 0 && sinceSeq < History[0].Seq && latestSeq > sinceSeq;
            }
        }

        public static bool RectsIntersect(int x1, int y1, int w1, int h1, int x2, int y2, int w2, int h2)
        {
            return x1 < x2 + w2 && x1 + w1 > x2 && y1 < y2 + h2 && y1 + h1 > y2;
        }
    }

    public class OcrBuilder
    {
        private double inverse = 1.0;
        private int width;
        private int height;
        private string language = "";
        private readonly List<object> lines = new List<object>();
        private string lineText;
        private List<object> words;

        public Dictionary<string, object> Result;

        public void Begin(double factor, int imageWidth, int imageHeight, string languageTag)
        {
            inverse = factor > 0 ? 1.0 / factor : 1.0;
            width = imageWidth;
            height = imageHeight;
            language = languageTag ?? "";
        }

        public void BeginLine(string text)
        {
            Flush();
            lineText = text ?? "";
            words = new List<object>();
        }

        public void AddWord(string text, double x, double y, double w, double h)
        {
            if (words == null) BeginLine("");
            words.Add(Worker.Box(text ?? "", x * inverse, y * inverse, w * inverse, h * inverse));
        }

        public void End()
        {
            Flush();
            Result = new Dictionary<string, object>();
            Result["width"] = width;
            Result["height"] = height;
            Result["language"] = language;
            Result["lines"] = lines;
        }

        private void Flush()
        {
            if (lineText == null) return;
            double x0 = double.MaxValue, y0 = double.MaxValue, x1 = double.MinValue, y1 = double.MinValue;
            foreach (object o in words)
            {
                Dictionary<string, object> word = (Dictionary<string, object>)o;
                double wx = Convert.ToDouble(word["x"]), wy = Convert.ToDouble(word["y"]);
                double ww = Convert.ToDouble(word["width"]), wh = Convert.ToDouble(word["height"]);
                x0 = Math.Min(x0, wx); y0 = Math.Min(y0, wy);
                x1 = Math.Max(x1, wx + ww); y1 = Math.Max(y1, wy + wh);
            }
            Dictionary<string, object> line = words.Count > 0
                ? Worker.Box(lineText, x0, y0, x1 - x0, y1 - y0)
                : Worker.Box(lineText, 0, 0, 0, 0);
            line["words"] = words;
            lines.Add(line);
            lineText = null;
            words = null;
        }
    }

    public static class Worker
    {
        public const string Version = "3";
        private static readonly JavaScriptSerializer Json = CreateSerializer();
        private static readonly HashSet<string> HeldButtons = new HashSet<string>();
        private static long lastUserPointerTicks;
        private static long lastSyntheticTicks;
        private static bool hookActive;
        private static IntPtr hookHandle = IntPtr.Zero;
        private static Win32.LowLevelMouseProc hookProc;
        private const int BorrowMoveSettleMs = 20;
        private const int BorrowUpSettleMs = 40;
        private const int BorrowScrollSettleMs = 30;
        private static bool borrowing;
        private static Win32.POINT borrowedCursor;
        private static List<string> borrowedModifiers = new List<string>();
        public static object PendingId;
        public static string PendingCmd;
        public static Dictionary<string, object> PendingArgs;

        private static JavaScriptSerializer CreateSerializer()
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = int.MaxValue;
            s.RecursionLimit = 256;
            return s;
        }

        public static void Init()
        {
            try { if (Win32.SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { }
            try { if (Win32.SetProcessDpiAwareness(2) == 0) return; } catch { }
            try { Win32.SetProcessDPIAware(); } catch { }
        }

        public static void InitTimers()
        {
            try { Win32.timeBeginPeriod(1); } catch { }
        }

        public static void StartPointerHook()
        {
            ManualResetEvent ready = new ManualResetEvent(false);
            Thread thread = new Thread(delegate ()
            {
                try
                {
                    hookProc = new Win32.LowLevelMouseProc(PointerHook);
                    hookHandle = Win32.SetWindowsHookEx(14, hookProc, Win32.GetModuleHandle(null), 0);
                    hookActive = hookHandle != IntPtr.Zero;
                }
                catch { hookActive = false; }
                ready.Set();
                if (!hookActive) return;
                Win32.MSG msg;
                while (Win32.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
            });
            thread.IsBackground = true;
            thread.Name = "jellybot-pointer-hook";
            thread.Start();
            ready.WaitOne(2000);
        }

        private static IntPtr PointerHook(int code, IntPtr wParam, IntPtr lParam)
        {
            if (code >= 0)
            {
                int flags = Marshal.ReadInt32(lParam, 12);
                if ((flags & 0x3) == 0) Interlocked.Exchange(ref lastUserPointerTicks, DateTime.UtcNow.Ticks);
            }
            return Win32.CallNextHookEx(hookHandle, code, wParam, lParam);
        }

        private static void MarkSynthetic()
        {
            Interlocked.Exchange(ref lastSyntheticTicks, DateTime.UtcNow.Ticks);
        }

        public static string ReadyLine()
        {
            Dictionary<string, object> ready = new Dictionary<string, object>();
            ready["ready"] = true;
            ready["version"] = Version;
            ready["pid"] = Process.GetCurrentProcess().Id;
            return Json.Serialize(ready);
        }

        // Returns the JSON response line, or "" when the command must be finished by the PowerShell host.
        public static string HandleLine(string line)
        {
            object id = null;
            try
            {
                Dictionary<string, object> request = Json.DeserializeObject(line) as Dictionary<string, object>;
                if (request == null) throw new WorkerException("invalid_request", "Request must be a JSON object.");
                id = request.ContainsKey("id") ? request["id"] : null;
                string cmd = request.ContainsKey("cmd") ? Convert.ToString(request["cmd"]) : "";
                Dictionary<string, object> args = (request.ContainsKey("args") ? request["args"] : null) as Dictionary<string, object>;
                if (args == null) args = new Dictionary<string, object>();
                if (cmd == "screen.ocr" || cmd == "screen.ocr_region")
                {
                    PendingId = id;
                    PendingCmd = cmd;
                    PendingArgs = args;
                    return "";
                }
                return Ok(id, Dispatch(cmd, args));
            }
            catch (Exception error)
            {
                return Fail(id, error);
            }
        }

        public static string Ok(object id, object result)
        {
            Dictionary<string, object> response = new Dictionary<string, object>();
            response["id"] = id;
            response["ok"] = true;
            response["result"] = result;
            return Json.Serialize(response);
        }

        public static string Fail(object id, Exception error)
        {
            Exception inner = error;
            while (inner.InnerException != null && !(inner is WorkerException)) inner = inner.InnerException;
            WorkerException known = inner as WorkerException;
            Dictionary<string, object> response = new Dictionary<string, object>();
            response["id"] = id;
            response["ok"] = false;
            response["code"] = known != null ? known.Code : "native_error";
            response["error"] = inner.Message;
            return Json.Serialize(response);
        }

        public static object Dispatch(string cmd, Dictionary<string, object> a)
        {
            switch (cmd)
            {
                case "ping": return Ping();
                case "system.info": return SystemInfo();
                case "permissions.request": return SystemInfo()["permissions"];
                case "screens": return Wrap("screens", Screens());
                case "mouse.position": return Position();
                case "input.activity": return InputActivity();
                case "input.sequence": return RunSequence(Arr(a, "events"));
                case "input.hover": return InputHover(a);
                case "input.click_at": return InputClickAt(a);
                case "input.drag_path": return InputDragPath(a);
                case "input.scroll_at": return InputScrollAt(a);
                case "input.button_at": return InputButtonAt(a);
                case "key.char_vk": return CharVk(Str(a, "char"));
                case "ui.find_app": return Wrap("app", FindApp(a.ContainsKey("target") ? a["target"] : null));
                case "ui.windows": return Wrap("windows", AppWindows(Int(a, "pid", 0)));
                case "ui.find": return UiFind(a);
                case "ui.snapshot": return UiSnapshot(a);
                case "ui.act_ref": return UiActRef(a);
                case "ui.batch_state": return BatchDesktopState(a);
                case "ui.dock": return Dock(Str(a, "name"));
                case "ui.menubar": return Menubar(Str(a, "menu"));
                case "ui.hit_test": return HitTest(Num(a, "x", 0), Num(a, "y", 0));
                case "ui.prepare_password": return PreparePassword(a);
                case "ui.fill_password": return FillPassword(a);
                case "ui.discard_password": return DiscardPassword(a);
                case "screen.capture": return Capture(a);
                case "screen.capture_b64": return CaptureBase64(a);
                case "screen.wait_change": return ScreenWaitChange(a);
                case "screen.diff_region": return ScreenDiffRegion(a);
                case "screen.frame_seq": return ScreenFrameSeq(a);
                default: throw new WorkerException("unknown_command", "Unknown command: " + cmd);
            }
        }

        // ---------------------------------------------------------------- args

        public static string Str(Dictionary<string, object> a, string key)
        {
            if (a == null || !a.ContainsKey(key) || a[key] == null) return null;
            return Convert.ToString(a[key], CultureInfo.InvariantCulture);
        }

        public static double Num(Dictionary<string, object> a, string key, double fallback)
        {
            if (a == null || !a.ContainsKey(key) || a[key] == null) return fallback;
            return Convert.ToDouble(a[key], CultureInfo.InvariantCulture);
        }

        public static int Int(Dictionary<string, object> a, string key, int fallback)
        {
            return (int)Math.Round(Num(a, key, fallback));
        }

        public static bool Bool(Dictionary<string, object> a, string key, bool fallback)
        {
            if (a == null || !a.ContainsKey(key) || a[key] == null) return fallback;
            return Convert.ToBoolean(a[key], CultureInfo.InvariantCulture);
        }

        public static object[] Arr(Dictionary<string, object> a, string key)
        {
            if (a == null || !a.ContainsKey(key) || a[key] == null) return null;
            object[] array = a[key] as object[];
            if (array != null) return array;
            ArrayList list = a[key] as ArrayList;
            return list != null ? list.ToArray() : null;
        }

        private static Dictionary<string, object> Wrap(string key, object value)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d[key] = value;
            return d;
        }

        private static double R1(double v) { return Math.Round(v, 1); }

        public static Dictionary<string, object> Point(double x, double y)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["x"] = R1(x);
            d["y"] = R1(y);
            return d;
        }

        public static Dictionary<string, object> Rect(double x, double y, double w, double h)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["x"] = R1(x);
            d["y"] = R1(y);
            d["width"] = R1(w);
            d["height"] = R1(h);
            return d;
        }

        public static Dictionary<string, object> Box(string text, double x, double y, double w, double h)
        {
            Dictionary<string, object> d = Rect(x, y, w, h);
            d["text"] = text;
            return d;
        }

        // ---------------------------------------------------------------- system

        private static Dictionary<string, object> Ping()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["version"] = Version;
            d["platform"] = "windows";
            d["pid"] = Process.GetCurrentProcess().Id;
            return d;
        }

        private static Dictionary<string, object> SystemInfo()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["version"] = Version;
            d["platform"] = "windows";
            d["screens"] = Screens();
            Dictionary<string, object> permissions = new Dictionary<string, object>();
            permissions["accessibility"] = true;
            permissions["screen_capture"] = true;
            permissions["hints"] = new List<object> {
                "Windows uses the current interactive session; no Accessibility / Screen Recording grant is needed.",
                "Pointer actions go to the window under the point (background), through UI Automation, or briefly borrow the cursor; result.delivery.mode says which.",
                "Input cannot reach windows of elevated (administrator) apps unless JellyBot itself runs elevated."
            };
            d["pointer_hook"] = hookActive;
            d["permissions"] = permissions;
            d["frontmost_pid"] = ForegroundPid();
            return d;
        }

        public static List<object> Screens()
        {
            List<object> list = new List<object>();
            Win32.MonitorEnumProc callback = delegate (IntPtr monitor, IntPtr hdc, ref Win32.RECT rect, IntPtr data)
            {
                Win32.MONITORINFOEX info = new Win32.MONITORINFOEX();
                info.cbSize = Marshal.SizeOf(typeof(Win32.MONITORINFOEX));
                if (Win32.GetMonitorInfo(monitor, ref info))
                {
                    double scale = 1.0;
                    try
                    {
                        uint dpiX, dpiY;
                        if (Win32.GetDpiForMonitor(monitor, 0, out dpiX, out dpiY) == 0 && dpiX > 0) scale = dpiX / 96.0;
                    }
                    catch { }
                    Win32.RECT r = info.rcMonitor;
                    Dictionary<string, object> s = new Dictionary<string, object>();
                    s["id"] = monitor.ToInt64();
                    s["is_main"] = (info.dwFlags & 1) != 0;
                    s["x"] = r.Left;
                    s["y"] = r.Top;
                    s["width"] = r.Right - r.Left;
                    s["height"] = r.Bottom - r.Top;
                    s["pixels_wide"] = r.Right - r.Left;
                    s["pixels_high"] = r.Bottom - r.Top;
                    s["scale"] = Math.Round(scale, 3);
                    s["device"] = info.szDevice ?? "";
                    list.Add(s);
                }
                return true;
            };
            Win32.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, callback, IntPtr.Zero);
            GC.KeepAlive(callback);
            if (list.Count == 0)
            {
                Dictionary<string, object> s = new Dictionary<string, object>();
                s["id"] = 0;
                s["is_main"] = true;
                s["x"] = Win32.GetSystemMetrics(76);
                s["y"] = Win32.GetSystemMetrics(77);
                s["width"] = Win32.GetSystemMetrics(78);
                s["height"] = Win32.GetSystemMetrics(79);
                s["pixels_wide"] = s["width"];
                s["pixels_high"] = s["height"];
                s["scale"] = 1.0;
                s["device"] = "";
                list.Add(s);
            }
            return list;
        }

        // ---------------------------------------------------------------- input

        private static Dictionary<string, object> Position()
        {
            Win32.POINT p;
            Win32.GetCursorPos(out p);
            return Point(p.X, p.Y);
        }

        private static void Send(Win32.INPUT input)
        {
            Win32.INPUT[] inputs = new Win32.INPUT[] { input };
            MarkSynthetic();
            if (Win32.SendInput(1, inputs, Marshal.SizeOf(typeof(Win32.INPUT))) == 0)
            {
                throw new WorkerException("input_blocked", "SendInput was blocked (error " + Marshal.GetLastWin32Error() + "). The target may be an elevated window or a secure desktop.");
            }
        }

        private static Win32.INPUT MouseInput(int dx, int dy, uint data, uint flags)
        {
            Win32.INPUT input = new Win32.INPUT();
            input.type = Win32.INPUT_MOUSE;
            input.u.mi.dx = dx;
            input.u.mi.dy = dy;
            input.u.mi.mouseData = data;
            input.u.mi.dwFlags = flags;
            return input;
        }

        private static Win32.INPUT KeyInput(ushort vk, ushort scan, uint flags)
        {
            Win32.INPUT input = new Win32.INPUT();
            input.type = Win32.INPUT_KEYBOARD;
            input.u.ki.wVk = vk;
            input.u.ki.wScan = scan;
            input.u.ki.dwFlags = flags;
            return input;
        }

        private static void MoveTo(double x, double y)
        {
            int vx = Win32.GetSystemMetrics(76), vy = Win32.GetSystemMetrics(77);
            int vw = Win32.GetSystemMetrics(78), vh = Win32.GetSystemMetrics(79);
            int nx = (int)Math.Round((x - vx) * 65535.0 / Math.Max(vw - 1, 1));
            int ny = (int)Math.Round((y - vy) * 65535.0 / Math.Max(vh - 1, 1));
            Send(MouseInput(nx, ny, 0, Win32.MOUSEEVENTF_MOVE | Win32.MOUSEEVENTF_ABSOLUTE | Win32.MOUSEEVENTF_VIRTUALDESK));
            int tx = (int)Math.Round(x), ty = (int)Math.Round(y);
            Win32.POINT p;
            if (Win32.GetCursorPos(out p) && (p.X != tx || p.Y != ty))
            {
                MarkSynthetic();
                Win32.SetCursorPos(tx, ty);
            }
        }

        private static uint ButtonFlag(string button, bool down)
        {
            switch (button)
            {
                case "right": return down ? Win32.MOUSEEVENTF_RIGHTDOWN : Win32.MOUSEEVENTF_RIGHTUP;
                case "middle": return down ? Win32.MOUSEEVENTF_MIDDLEDOWN : Win32.MOUSEEVENTF_MIDDLEUP;
                default: return down ? Win32.MOUSEEVENTF_LEFTDOWN : Win32.MOUSEEVENTF_LEFTUP;
            }
        }

        private static Dictionary<string, object> RunSequence(object[] events)
        {
            if (events == null) throw new WorkerException("invalid_arguments", "events is required");
            foreach (object item in events)
            {
                Dictionary<string, object> e = item as Dictionary<string, object>;
                if (e == null) continue;
                string type = Str(e, "t");
                switch (type)
                {
                    case "move":
                        MoveTo(Num(e, "x", 0), Num(e, "y", 0));
                        break;
                    case "button":
                    {
                        string button = Str(e, "button") ?? "left";
                        bool down = Bool(e, "down", true);
                        if (e.ContainsKey("x") && e.ContainsKey("y") && e["x"] != null && e["y"] != null) MoveTo(Num(e, "x", 0), Num(e, "y", 0));
                        Send(MouseInput(0, 0, 0, ButtonFlag(button, down)));
                        if (down) HeldButtons.Add(button); else HeldButtons.Remove(button);
                        break;
                    }
                    case "scroll":
                    {
                        double factor = Str(e, "unit") == "pixel" ? 1.0 : 120.0;
                        int dy = (int)Math.Round(Num(e, "dy", 0) * factor);
                        int dx = (int)Math.Round(Num(e, "dx", 0) * factor);
                        if (dy != 0) Send(MouseInput(0, 0, unchecked((uint)dy), Win32.MOUSEEVENTF_WHEEL));
                        if (dx != 0) Send(MouseInput(0, 0, unchecked((uint)dx), Win32.MOUSEEVENTF_HWHEEL));
                        break;
                    }
                    case "vk":
                    {
                        ushort vk = (ushort)Int(e, "code", 0);
                        uint flags = (Bool(e, "down", true) ? 0u : Win32.KEYEVENTF_KEYUP) | (Bool(e, "extended", false) ? Win32.KEYEVENTF_EXTENDEDKEY : 0u);
                        Send(KeyInput(vk, (ushort)Win32.MapVirtualKey(vk, 0), flags));
                        break;
                    }
                    case "char":
                    {
                        string text = Str(e, "text") ?? "";
                        uint flags = Win32.KEYEVENTF_UNICODE | (Bool(e, "down", true) ? 0u : Win32.KEYEVENTF_KEYUP);
                        foreach (char unit in text) Send(KeyInput(0, unit, flags));
                        break;
                    }
                    case "sleep":
                    {
                        int ms = Int(e, "ms", 0);
                        if (ms > 0) Thread.Sleep(ms);
                        break;
                    }
                    default:
                        throw new WorkerException("invalid_arguments", "Unknown input event type: " + type);
                }
            }
            Dictionary<string, object> result = Position();
            result["held_buttons"] = new List<string>(HeldButtons);
            return result;
        }

        private static Dictionary<string, object> CharVk(string ch)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (string.IsNullOrEmpty(ch) || ch.Length != 1)
            {
                d["vk"] = null;
                return d;
            }
            short scan = Win32.VkKeyScan(ch[0]);
            if (scan == -1)
            {
                d["vk"] = null;
                return d;
            }
            d["vk"] = scan & 0xFF;
            d["shift_state"] = (scan >> 8) & 0xFF;
            return d;
        }

        private static readonly HashSet<string> DesktopClasses = new HashSet<string> { "Progman", "WorkerW" };

        private static readonly HashSet<string> SurfaceClasses = new HashSet<string> {
            "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "NotifyIconOverflowWindow", "TopLevelWindowForOverflowXamlIsland",
            "Windows.UI.Core.CoreWindow", "XamlExplorerHostIslandWindow", "Xaml_WindowedPopupClass", "MultitaskingViewFrame",
            "ForegroundStaging"
        };

        private static readonly HashSet<string> DeafClasses = new HashSet<string> {
            "ApplicationFrameWindow", "ApplicationFrameInputSinkWindow", "Windows.UI.Core.CoreWindow",
            "Windows.UI.Input.InputSite.WindowClass", "Microsoft.UI.Content.DesktopChildSiteBridge",
            "Windows.UI.Composition.DesktopWindowContentBridge", "InputSiteWindowClass", "#32768"
        };

        private static Dictionary<string, object> InputActivity()
        {
            Win32.POINT cursor;
            Win32.GetCursorPos(out cursor);
            long now = DateTime.UtcNow.Ticks;
            double idle = 1e9;
            if (hookActive)
            {
                long last = Interlocked.Read(ref lastUserPointerTicks);
                if (last != 0) idle = (now - last) / 1e7;
            }
            else
            {
                Win32.LASTINPUTINFO info = new Win32.LASTINPUTINFO();
                info.cbSize = (uint)Marshal.SizeOf(typeof(Win32.LASTINPUTINFO));
                if (Win32.GetLastInputInfo(ref info)) idle = unchecked((uint)Environment.TickCount - info.dwTime) / 1000.0;
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["pointer_idle_s"] = Math.Round(idle, 3);
            d["cursor"] = Point(cursor.X, cursor.Y);
            long synthetic = Interlocked.Read(ref lastSyntheticTicks);
            if (synthetic != 0) d["synthetic_age_s"] = Math.Round((now - synthetic) / 1e7, 3);
            d["source"] = hookActive ? "hook" : "last_input";
            return d;
        }

        private static string ClassOf(IntPtr hwnd)
        {
            StringBuilder cls = new StringBuilder(256);
            Win32.GetClassName(hwnd, cls, cls.Capacity);
            return cls.ToString();
        }

        private static Win32.POINT ScreenPoint(double x, double y)
        {
            Win32.POINT p;
            p.X = (int)Math.Round(x);
            p.Y = (int)Math.Round(y);
            return p;
        }

        private static PointerTarget TargetAt(double x, double y)
        {
            IntPtr hwnd = Win32.WindowFromPoint(ScreenPoint(x, y));
            if (hwnd == IntPtr.Zero) return null;
            IntPtr root = Win32.GetAncestor(hwnd, 2);
            if (root == IntPtr.Zero) root = hwnd;
            PointerTarget t = new PointerTarget();
            t.Hwnd = hwnd;
            t.Root = root;
            uint pid;
            Win32.GetWindowThreadProcessId(root, out pid);
            t.Pid = (int)pid;
            t.ClassName = ClassOf(hwnd);
            t.RootClass = root == hwnd ? t.ClassName : ClassOf(root);
            t.Desktop = DesktopClasses.Contains(t.RootClass);
            t.Surface = SurfaceClasses.Contains(t.RootClass);
            t.Deaf = t.Surface || DeafClasses.Contains(t.ClassName) || DeafClasses.Contains(t.RootClass);
            if (!t.Deaf && !t.Desktop && hwnd == root) t.Deaf = DeafChildAt(root, x, y);
            return t;
        }

        private static bool DeafChildAt(IntPtr root, double x, double y)
        {
            bool found = false;
            Win32.POINT p = ScreenPoint(x, y);
            Win32.EnumWindowsProc callback = delegate (IntPtr hwnd, IntPtr lParam)
            {
                if (!Win32.IsWindowVisible(hwnd) || !DeafClasses.Contains(ClassOf(hwnd))) return true;
                Win32.RECT r;
                if (Win32.GetWindowRect(hwnd, out r) && p.X >= r.Left && p.X < r.Right && p.Y >= r.Top && p.Y < r.Bottom)
                {
                    found = true;
                    return false;
                }
                return true;
            };
            Win32.EnumChildWindows(root, callback, IntPtr.Zero);
            GC.KeepAlive(callback);
            return found;
        }

        private static double MonitorScaleAt(double x, double y)
        {
            try
            {
                uint dpiX, dpiY;
                if (Win32.GetDpiForMonitor(Win32.MonitorFromPoint(ScreenPoint(x, y), 2), 0, out dpiX, out dpiY) == 0 && dpiX > 0) return dpiX / 96.0;
            }
            catch { }
            return 1.0;
        }

        private static bool CaptionAt(double x, double y)
        {
            AutomationElement element = ElementAt(x, y);
            if (element == null) return false;
            try
            {
                ControlType type = element.Current.ControlType;
                if (type == ControlType.TitleBar || type == ControlType.Window || type == ControlType.Pane || type == ControlType.ToolBar) return true;
                AutomationElement parent = TreeWalker.ControlViewWalker.GetParent(element);
                return type == ControlType.Text && parent != null && parent.Current.ControlType == ControlType.TitleBar;
            }
            catch { return false; }
        }

        private static IntPtr MakeLParam(int lo, int hi)
        {
            return new IntPtr(unchecked((int)((((uint)hi & 0xFFFF) << 16) | ((uint)lo & 0xFFFF))));
        }

        private static IntPtr ClientLParam(IntPtr hwnd, double x, double y)
        {
            Win32.POINT origin = new Win32.POINT();
            Win32.ClientToScreen(hwnd, ref origin);
            return MakeLParam((int)Math.Round(x - origin.X), (int)Math.Round(y - origin.Y));
        }

        private static IntPtr ScreenLParam(double x, double y)
        {
            Win32.POINT p = ScreenPoint(x, y);
            return MakeLParam(p.X, p.Y);
        }

        private static int ButtonMask(string button)
        {
            switch (button)
            {
                case "right": return 0x0002;
                case "middle": return 0x0010;
                default: return 0x0001;
            }
        }

        private static int HeldMask()
        {
            int mask = 0;
            foreach (string button in HeldButtons) mask |= ButtonMask(button);
            return mask;
        }

        private static bool Post(IntPtr hwnd, uint message, int wParam, IntPtr lParam)
        {
            return Win32.PostMessage(hwnd, message, new IntPtr(wParam), lParam);
        }

        private static void Pause(int ms)
        {
            if (ms > 0) Thread.Sleep(ms);
        }

        private static List<string> Modifiers(Dictionary<string, object> a)
        {
            List<string> names = new List<string>();
            object[] raw = Arr(a, "modifiers");
            if (raw == null) return names;
            foreach (object item in raw)
            {
                string name = Convert.ToString(item, CultureInfo.InvariantCulture);
                if (!string.IsNullOrEmpty(name) && !names.Contains(name)) names.Add(name);
            }
            return names;
        }

        private static void PressModifiers(List<string> names, bool down)
        {
            List<string> ordered = new List<string>(names);
            if (!down) ordered.Reverse();
            foreach (string name in ordered)
            {
                ushort vk;
                bool extended = false;
                switch (name)
                {
                    case "ctrl": vk = 0x11; break;
                    case "shift": vk = 0x10; break;
                    case "alt": vk = 0x12; break;
                    case "win": vk = 0x5B; extended = true; break;
                    default: continue;
                }
                uint flags = (down ? 0u : Win32.KEYEVENTF_KEYUP) | (extended ? Win32.KEYEVENTF_EXTENDEDKEY : 0u);
                Send(KeyInput(vk, (ushort)Win32.MapVirtualKey(vk, 0), flags));
                Thread.Sleep(8);
            }
        }

        private static List<Dictionary<string, object>> PointList(Dictionary<string, object> a, string key)
        {
            List<Dictionary<string, object>> points = new List<Dictionary<string, object>>();
            object[] raw = Arr(a, key);
            if (raw == null) return points;
            foreach (object item in raw)
            {
                Dictionary<string, object> entry = item as Dictionary<string, object>;
                if (entry == null || !entry.ContainsKey("x") || !entry.ContainsKey("y")) continue;
                points.Add(Point(Num(entry, "x", 0), Num(entry, "y", 0)));
            }
            return points;
        }

        private static double PX(Dictionary<string, object> p) { return Convert.ToDouble(p["x"], CultureInfo.InvariantCulture); }
        private static double PY(Dictionary<string, object> p) { return Convert.ToDouble(p["y"], CultureInfo.InvariantCulture); }

        private static Dictionary<string, object> BackgroundDelivery(PointerTarget t)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["mode"] = "background";
            d["pid"] = t.Pid;
            d["window"] = t.Hwnd.ToInt64();
            d["app"] = ProcessName(t.Pid);
            return d;
        }

        private static Dictionary<string, object> BorrowedDelivery(bool restored, string reason, PointerTarget t)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["mode"] = "borrowed";
            d["cursor_restored"] = restored;
            if (reason != null) d["reason"] = reason;
            if (t != null)
            {
                d["pid"] = t.Pid;
                d["window"] = t.Hwnd.ToInt64();
                d["app"] = ProcessName(t.Pid);
            }
            return d;
        }

        private static bool RunBounded(ThreadStart action, int timeoutMs)
        {
            Exception failure = null;
            Thread thread = new Thread(delegate ()
            {
                try { action(); }
                catch (Exception error) { failure = error; }
            });
            thread.IsBackground = true;
            thread.Start();
            if (!thread.Join(timeoutMs)) return true;
            return failure == null;
        }

        private static AutomationElement ElementAt(double x, double y)
        {
            try { return AutomationElement.FromPoint(new System.Windows.Point(x, y)); }
            catch { return null; }
        }

        private static Dictionary<string, object> AccessibilityDelivery(string action, AutomationElement element)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["mode"] = "accessibility";
            d["action"] = action;
            d["role"] = RoleOf(element) ?? "";
            d["name"] = NameOf(element) ?? "";
            try { d["pid"] = element.Current.ProcessId; } catch { }
            return d;
        }

        private static Dictionary<string, object> PressByAutomation(double x, double y)
        {
            AutomationElement element = ElementAt(x, y);
            TreeWalker walker = TreeWalker.ControlViewWalker;
            for (int depth = 0; element != null && depth < 5; depth++)
            {
                object pattern;
                if (element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
                {
                    InvokePattern invoke = (InvokePattern)pattern;
                    if (RunBounded(delegate () { invoke.Invoke(); }, 1500)) return AccessibilityDelivery("Invoke", element);
                    return null;
                }
                if (element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern))
                {
                    TogglePattern toggle = (TogglePattern)pattern;
                    if (RunBounded(delegate () { toggle.Toggle(); }, 1500)) return AccessibilityDelivery("Toggle", element);
                    return null;
                }
                if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern))
                {
                    SelectionItemPattern item = (SelectionItemPattern)pattern;
                    if (RunBounded(delegate () { item.Select(); }, 1500)) return AccessibilityDelivery("Select", element);
                    return null;
                }
                if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))
                {
                    ExpandCollapsePattern expand = (ExpandCollapsePattern)pattern;
                    bool collapsed = expand.Current.ExpandCollapseState == ExpandCollapseState.Collapsed;
                    if (RunBounded(delegate () { if (collapsed) expand.Expand(); else expand.Collapse(); }, 1500))
                    {
                        return AccessibilityDelivery(collapsed ? "Expand" : "Collapse", element);
                    }
                    return null;
                }
                try { element = walker.GetParent(element); }
                catch { element = null; }
                if (element == AutomationElement.RootElement) break;
            }
            return null;
        }

        private static Dictionary<string, object> MoveOrResizeWindow(PointerTarget t, double sx, double sy, double ex, double ey)
        {
            if (Win32.IsZoomed(t.Root) || Win32.IsIconic(t.Root)) return null;
            IntPtr hit;
            if (Win32.SendMessageTimeout(t.Root, 0x0084, IntPtr.Zero, ScreenLParam(sx, sy), 0x0002, 500, out hit) == IntPtr.Zero) return null;
            int code = unchecked((int)hit.ToInt64());
            Win32.RECT r;
            if (!Win32.GetWindowRect(t.Root, out r)) return null;
            int dx = (int)Math.Round(ex - sx), dy = (int)Math.Round(ey - sy);
            int left = r.Left, top = r.Top, right = r.Right, bottom = r.Bottom;
            double scale = MonitorScaleAt(sx, sy);
            double edge = 16 * scale;
            bool nearLeft = sx - r.Left <= edge, nearRight = r.Right - sx <= edge;
            bool nearTop = sy - r.Top <= edge, nearBottom = r.Bottom - sy <= edge;
            string control = "window_resize";
            switch (code)
            {
                case 2:
                    if (sy - r.Top > 64 * scale || !CaptionAt(sx, sy)) return null;
                    left += dx; right += dx; top += dy; bottom += dy; control = "window_move";
                    break;
                case 10: if (!nearLeft) return null; left += dx; break;
                case 11: if (!nearRight) return null; right += dx; break;
                case 12: if (!nearTop) return null; top += dy; break;
                case 13: if (!nearLeft || !nearTop) return null; left += dx; top += dy; break;
                case 14: if (!nearRight || !nearTop) return null; right += dx; top += dy; break;
                case 15: if (!nearBottom) return null; bottom += dy; break;
                case 16: if (!nearLeft || !nearBottom) return null; left += dx; bottom += dy; break;
                case 17: if (!nearRight || !nearBottom) return null; right += dx; bottom += dy; break;
                default: return null;
            }
            if (right - left < 40 || bottom - top < 40) return null;
            if (!Win32.SetWindowPos(t.Root, IntPtr.Zero, left, top, right - left, bottom - top, 0x0004 | 0x0010)) return null;
            Win32.RECT now;
            Win32.GetWindowRect(t.Root, out now);
            if (now.Left == r.Left && now.Top == r.Top && now.Right == r.Right && now.Bottom == r.Bottom) return null;
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["mode"] = "accessibility";
            d["control"] = control;
            d["frame"] = Rect(now.Left, now.Top, now.Right - now.Left, now.Bottom - now.Top);
            d["pid"] = t.Pid;
            return d;
        }

        private static Dictionary<string, object> SetSlider(double sx, double sy, double ex, double ey)
        {
            AutomationElement element = ElementAt(sx, sy);
            TreeWalker walker = TreeWalker.ControlViewWalker;
            for (int depth = 0; element != null && depth < 3; depth++)
            {
                try { if (element.Current.ControlType == ControlType.Slider) break; } catch { return null; }
                try { element = walker.GetParent(element); } catch { return null; }
            }
            if (element == null) return null;
            try
            {
                if (element.Current.ControlType != ControlType.Slider) return null;
                object pattern;
                if (!element.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern)) return null;
                RangeValuePattern range = (RangeValuePattern)pattern;
                if (range.Current.IsReadOnly) return null;
                System.Windows.Rect frame = element.Current.BoundingRectangle;
                if (frame.IsEmpty || frame.Width <= 0 || frame.Height <= 0) return null;
                double minimum = range.Current.Minimum, maximum = range.Current.Maximum;
                if (maximum <= minimum) return null;
                OrientationType orientation = element.Current.Orientation;
                bool vertical = orientation == OrientationType.Vertical || (orientation == OrientationType.None && frame.Height > frame.Width);
                double fraction = vertical ? 1 - (ey - frame.Top) / frame.Height : (ex - frame.Left) / frame.Width;
                double wanted = minimum + Math.Max(0, Math.Min(1, fraction)) * (maximum - minimum);
                double value = range.Current.Value;
                if (Math.Abs(value - wanted) > (maximum - minimum) * 0.02)
                {
                    if (!RunBounded(delegate () { range.SetValue(wanted); }, 1500)) return null;
                    Thread.Sleep(120);
                    value = range.Current.Value;
                }
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["mode"] = "accessibility";
                d["control"] = "slider";
                d["value"] = value;
                d["target_value"] = wanted;
                d["pid"] = element.Current.ProcessId;
                return d;
            }
            catch { return null; }
        }

        private static void BeginBorrow()
        {
            if (borrowing) return;
            MarkSynthetic();
            Win32.GetCursorPos(out borrowedCursor);
            borrowing = true;
        }

        private static bool EndBorrow(double x, double y)
        {
            if (!borrowing) return false;
            MarkSynthetic();
            Win32.POINT now;
            Win32.GetCursorPos(out now);
            bool restored = false;
            if (Math.Abs(now.X - Math.Round(x)) <= 2.0 && Math.Abs(now.Y - Math.Round(y)) <= 2.0)
            {
                Win32.SetCursorPos(borrowedCursor.X, borrowedCursor.Y);
                MarkSynthetic();
                Win32.POINT after;
                Win32.GetCursorPos(out after);
                restored = Math.Abs(after.X - borrowedCursor.X) <= 1 && Math.Abs(after.Y - borrowedCursor.Y) <= 1;
            }
            borrowing = false;
            return restored;
        }

        private static bool Busy()
        {
            return borrowing;
        }

        private static Dictionary<string, object> InputHover(Dictionary<string, object> a)
        {
            List<Dictionary<string, object>> points = PointList(a, "points");
            if (points.Count == 0) throw new WorkerException("invalid_arguments", "points is required");
            int interval = Math.Max(0, Int(a, "interval_ms", 0));
            Win32.POINT before;
            Win32.GetCursorPos(out before);
            PointerTarget last = null;
            for (int i = 0; i < points.Count; i++)
            {
                double x = PX(points[i]), y = PY(points[i]);
                if (borrowing)
                {
                    MoveTo(x, y);
                    last = TargetAt(x, y);
                }
                else
                {
                    PointerTarget t = TargetAt(x, y);
                    if (t != null && !t.Desktop && !t.Deaf && Post(t.Hwnd, 0x0200, HeldMask(), ClientLParam(t.Hwnd, x, y))) last = t;
                }
                if (i < points.Count - 1) Pause(interval);
            }
            Win32.POINT after;
            Win32.GetCursorPos(out after);
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["hovered"] = points.Count;
            d["target_pid"] = last != null ? (object)last.Pid : null;
            d["target_window"] = last != null ? (object)last.Hwnd.ToInt64() : null;
            d["pointer_moved"] = Math.Abs(after.X - before.X) + Math.Abs(after.Y - before.Y) > 0;
            return d;
        }

        private static Dictionary<string, object> Clicked(double x, double y, int clicks, Dictionary<string, object> delivery)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["clicked"] = Point(x, y);
            d["clicks"] = clicks;
            d["delivery"] = delivery;
            return d;
        }

        private static Dictionary<string, object> InputClickAt(Dictionary<string, object> a)
        {
            double x = Num(a, "x", 0), y = Num(a, "y", 0);
            string button = Str(a, "button") ?? "left";
            int clicks = Math.Max(1, Math.Min(3, Int(a, "clicks", 1)));
            int holdMs = Math.Max(0, Int(a, "hold_ms", 50));
            int gapMs = Math.Max(0, Int(a, "gap_ms", 30));
            List<string> mods = Modifiers(a);
            PointerTarget t = TargetAt(x, y);
            if (Str(a, "delivery") != "borrow" && !Busy() && t != null && t.Surface && clicks == 1 && mods.Count == 0 && button == "left")
            {
                Dictionary<string, object> pressed = PressByAutomation(x, y);
                if (pressed != null) return Clicked(x, y, 1, pressed);
            }
            bool ownBorrow = !borrowing;
            BeginBorrow();
            bool restored = false;
            try
            {
                MoveTo(x, y);
                Thread.Sleep(BorrowMoveSettleMs);
                PressModifiers(mods, true);
                try
                {
                    for (int i = 1; i <= clicks; i++)
                    {
                        Send(MouseInput(0, 0, 0, ButtonFlag(button, true)));
                        Pause(holdMs);
                        Send(MouseInput(0, 0, 0, ButtonFlag(button, false)));
                        if (i < clicks) Pause(gapMs);
                    }
                    Thread.Sleep(BorrowUpSettleMs);
                }
                finally
                {
                    PressModifiers(mods, false);
                }
            }
            finally
            {
                if (ownBorrow) restored = EndBorrow(x, y);
            }
            return Clicked(x, y, clicks, BorrowedDelivery(restored, null, t));
        }

        private static Dictionary<string, object> Dragged(Dictionary<string, object> summary, Dictionary<string, object> delivery)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["dragged"] = summary;
            d["delivery"] = delivery;
            return d;
        }

        private static Dictionary<string, object> InputDragPath(Dictionary<string, object> a)
        {
            List<Dictionary<string, object>> points = PointList(a, "points");
            if (points.Count < 2) throw new WorkerException("invalid_arguments", "points needs at least a start and an end");
            string button = Str(a, "button") ?? "left";
            int intervalMs = Math.Max(1, Int(a, "interval_ms", 8));
            int settleMs = Math.Max(0, Int(a, "settle_ms", 60));
            Dictionary<string, object> start = points[0], end = points[points.Count - 1];
            double sx = PX(start), sy = PY(start), ex = PX(end), ey = PY(end);
            Dictionary<string, object> summary = new Dictionary<string, object>();
            summary["from"] = start;
            summary["to"] = end;
            summary["frames"] = points.Count;
            PointerTarget t = TargetAt(sx, sy);
            if (Str(a, "delivery") != "borrow" && !Busy() && t != null && !t.Desktop && button == "left" && !t.Surface)
            {
                Dictionary<string, object> adjusted = MoveOrResizeWindow(t, sx, sy, ex, ey) ?? SetSlider(sx, sy, ex, ey);
                if (adjusted != null) return Dragged(summary, adjusted);
            }
            bool ownBorrow = !borrowing;
            BeginBorrow();
            bool restored = false;
            try
            {
                MoveTo(sx, sy);
                Thread.Sleep(BorrowMoveSettleMs);
                Send(MouseInput(0, 0, 0, ButtonFlag(button, true)));
                try
                {
                    Pause(settleMs);
                    for (int i = 1; i < points.Count; i++)
                    {
                        MoveTo(PX(points[i]), PY(points[i]));
                        Pause(intervalMs);
                    }
                    Pause(settleMs);
                }
                finally
                {
                    Send(MouseInput(0, 0, 0, ButtonFlag(button, false)));
                    Thread.Sleep(BorrowUpSettleMs);
                }
            }
            finally
            {
                if (ownBorrow) restored = EndBorrow(ex, ey);
            }
            return Dragged(summary, BorrowedDelivery(restored, null, t));
        }

        private static List<int> WheelSteps(int amount, bool pixel)
        {
            List<int> steps = new List<int>();
            if (amount == 0) return steps;
            int sign = amount < 0 ? -1 : 1;
            int remaining = Math.Abs(amount);
            if (pixel)
            {
                while (remaining > 0)
                {
                    int chunk = Math.Min(remaining, 30000);
                    steps.Add(sign * chunk);
                    remaining -= chunk;
                }
                return steps;
            }
            for (int i = 0; i < Math.Min(remaining, 100); i++) steps.Add(sign * 120);
            return steps;
        }

        private static Dictionary<string, object> InputScrollAt(Dictionary<string, object> a)
        {
            Win32.POINT cursor;
            Win32.GetCursorPos(out cursor);
            double x = Num(a, "x", cursor.X), y = Num(a, "y", cursor.Y);
            bool pixel = Str(a, "unit") == "pixel";
            int dy = (int)Math.Round(Num(a, "dy", 0)), dx = (int)Math.Round(Num(a, "dx", 0));
            Dictionary<string, object> scrolled = new Dictionary<string, object>();
            scrolled["delta_x"] = dx;
            scrolled["delta_y"] = dy;
            PointerTarget t = TargetAt(x, y);
            string reason = null;
            if (Str(a, "delivery") != "borrow")
            {
                if (Busy()) reason = "button_held";
                else if (t == null) reason = "no_window";
                else if (t.Desktop) reason = "desktop";
                else if (t.Deaf) reason = t.Surface ? "system_surface" : "input_sink";
                else
                {
                    IntPtr l = ScreenLParam(x, y);
                    bool ok = true;
                    foreach (int step in WheelSteps(dy, pixel)) ok &= Post(t.Hwnd, 0x020A, (int)MakeLParam(HeldMask(), step).ToInt64(), l);
                    foreach (int step in WheelSteps(dx, pixel)) ok &= Post(t.Hwnd, 0x020E, (int)MakeLParam(HeldMask(), step).ToInt64(), l);
                    if (ok)
                    {
                        Dictionary<string, object> done = new Dictionary<string, object>();
                        done["scrolled"] = scrolled;
                        done["at"] = Point(x, y);
                        done["delivery"] = BackgroundDelivery(t);
                        return done;
                    }
                    reason = "post_blocked";
                }
            }
            bool ownBorrow = !borrowing;
            BeginBorrow();
            bool restored = false;
            try
            {
                MoveTo(x, y);
                Thread.Sleep(BorrowMoveSettleMs);
                foreach (int step in WheelSteps(dy, pixel)) Send(MouseInput(0, 0, unchecked((uint)step), Win32.MOUSEEVENTF_WHEEL));
                foreach (int step in WheelSteps(dx, pixel)) Send(MouseInput(0, 0, unchecked((uint)step), Win32.MOUSEEVENTF_HWHEEL));
                Thread.Sleep(BorrowScrollSettleMs);
            }
            finally
            {
                if (ownBorrow) restored = EndBorrow(x, y);
            }
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["scrolled"] = scrolled;
            result["at"] = Point(x, y);
            result["delivery"] = BorrowedDelivery(restored, reason, t);
            return result;
        }

        private static Dictionary<string, object> InputButtonAt(Dictionary<string, object> a)
        {
            string button = Str(a, "button") ?? "left";
            bool down = Bool(a, "down", true);
            List<string> mods = Modifiers(a);
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["button"] = button;
            if (down)
            {
                Win32.POINT cursor;
                Win32.GetCursorPos(out cursor);
                double x = Num(a, "x", cursor.X), y = Num(a, "y", cursor.Y);
                PointerTarget t = TargetAt(x, y);
                BeginBorrow();
                MoveTo(x, y);
                Thread.Sleep(BorrowMoveSettleMs);
                PressModifiers(mods, true);
                foreach (string mod in mods) if (!borrowedModifiers.Contains(mod)) borrowedModifiers.Add(mod);
                Send(MouseInput(0, 0, 0, ButtonFlag(button, true)));
                HeldButtons.Add(button);
                d["held"] = Point(x, y);
                d["held_buttons"] = new List<string>(HeldButtons);
                d["delivery"] = BorrowedDelivery(false, null, t);
                return d;
            }
            Win32.POINT at;
            Win32.GetCursorPos(out at);
            PointerTarget releaseTarget = TargetAt(at.X, at.Y);
            bool restored = false;
            try
            {
                Send(MouseInput(0, 0, 0, ButtonFlag(button, false)));
                Thread.Sleep(BorrowUpSettleMs);
            }
            finally
            {
                HeldButtons.Remove(button);
                if (HeldButtons.Count == 0 && borrowedModifiers.Count > 0)
                {
                    List<string> held = new List<string>(borrowedModifiers);
                    borrowedModifiers.Clear();
                    PressModifiers(held, false);
                }
                if (HeldButtons.Count == 0) restored = EndBorrow(at.X, at.Y);
            }
            d["released"] = Point(at.X, at.Y);
            d["held_buttons"] = new List<string>(HeldButtons);
            d["delivery"] = BorrowedDelivery(restored, null, releaseTarget);
            return d;
        }

        // ---------------------------------------------------------------- apps & windows

        public static List<WindowInfo> TopWindows()
        {
            List<WindowInfo> list = new List<WindowInfo>();
            Win32.EnumWindowsProc callback = delegate (IntPtr hwnd, IntPtr lParam)
            {
                if (!Win32.IsWindowVisible(hwnd)) return true;
                try
                {
                    int cloaked;
                    if (Win32.DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
                }
                catch { }
                WindowInfo info = new WindowInfo();
                info.Hwnd = hwnd;
                uint pid;
                Win32.GetWindowThreadProcessId(hwnd, out pid);
                info.Pid = (int)pid;
                int length = Win32.GetWindowTextLength(hwnd);
                StringBuilder title = new StringBuilder(length + 2);
                Win32.GetWindowText(hwnd, title, title.Capacity);
                info.Title = title.ToString();
                StringBuilder cls = new StringBuilder(256);
                Win32.GetClassName(hwnd, cls, cls.Capacity);
                info.ClassName = cls.ToString();
                Win32.GetWindowRect(hwnd, out info.Rect);
                info.Minimized = Win32.IsIconic(hwnd);
                list.Add(info);
                return true;
            };
            Win32.EnumWindows(callback, IntPtr.Zero);
            GC.KeepAlive(callback);
            return list;
        }

        public static int ForegroundPid()
        {
            IntPtr hwnd = Win32.GetForegroundWindow();
            if (hwnd == IntPtr.Zero) return 0;
            uint pid;
            Win32.GetWindowThreadProcessId(hwnd, out pid);
            return (int)pid;
        }

        private static string ProcessName(int pid)
        {
            try { return Process.GetProcessById(pid).ProcessName + ".exe"; }
            catch { return ""; }
        }

        private static Dictionary<string, object> AppInfo(int pid, string name)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["pid"] = pid;
            d["name"] = name;
            d["bundle_id"] = "";
            return d;
        }

        private static string Stem(string name)
        {
            string lower = (name ?? "").ToLowerInvariant();
            return lower.EndsWith(".exe") ? lower.Substring(0, lower.Length - 4) : lower;
        }

        public static Dictionary<string, object> FindApp(object target)
        {
            if (target == null) return null;
            List<WindowInfo> windows = TopWindows();
            string text = Convert.ToString(target, CultureInfo.InvariantCulture).Trim();
            int pid;
            if (int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out pid))
            {
                string name = ProcessName(pid);
                bool hasWindow = false;
                foreach (WindowInfo w in windows) if (w.Pid == pid) { hasWindow = true; break; }
                return name.Length > 0 || hasWindow ? AppInfo(pid, name) : null;
            }

            string wanted = Stem(text);
            List<int> order = new List<int>();
            HashSet<int> seen = new HashSet<int>();
            foreach (WindowInfo w in windows) if (w.Pid > 0 && seen.Add(w.Pid)) order.Add(w.Pid);
            Dictionary<int, string> names = new Dictionary<int, string>();
            foreach (Process p in Process.GetProcesses())
            {
                try
                {
                    names[p.Id] = p.ProcessName + ".exe";
                    if (seen.Add(p.Id)) order.Add(p.Id);
                }
                catch { }
            }
            foreach (int id in order)
            {
                string name;
                if (names.TryGetValue(id, out name) && Stem(name) == wanted) return AppInfo(id, name);
            }
            foreach (int id in order)
            {
                string name;
                if (names.TryGetValue(id, out name) && wanted.Length > 0 && Stem(name).Contains(wanted)) return AppInfo(id, name);
            }
            string lowered = text.ToLowerInvariant();
            foreach (WindowInfo w in windows)
            {
                if (!string.IsNullOrEmpty(w.Title) && w.Title.ToLowerInvariant().Contains(lowered)) return AppInfo(w.Pid, ProcessName(w.Pid));
            }
            return null;
        }

        public static List<object> AppWindows(int pid)
        {
            IntPtr foreground = Win32.GetForegroundWindow();
            List<object> list = new List<object>();
            foreach (WindowInfo w in TopWindows())
            {
                if (w.Pid != pid) continue;
                int width = w.Rect.Right - w.Rect.Left, height = w.Rect.Bottom - w.Rect.Top;
                if (width <= 0 || height <= 0) continue;
                Dictionary<string, object> d = Rect(w.Rect.Left, w.Rect.Top, width, height);
                d["title"] = w.Title;
                d["active"] = w.Hwnd == foreground;
                d["minimized"] = w.Minimized;
                d["handle"] = w.Hwnd.ToInt64();
                list.Add(d);
            }
            return list;
        }

        // ---------------------------------------------------------------- UI Automation

        private static Dictionary<string, object> BatchDesktopState(Dictionary<string, object> args)
        {
            IntPtr hwnd = Win32.GetForegroundWindow();
            uint pid;
            Win32.GetWindowThreadProcessId(hwnd, out pid);
            var result = new Dictionary<string, object> { { "pid", (int)pid }, { "window", null }, { "modal", false } };
            if (args.ContainsKey("x") && args.ContainsKey("y"))
            {
                var point = new Win32.POINT { X = Int(args, "x", 0), Y = Int(args, "y", 0) };
                IntPtr hit = Win32.GetAncestor(Win32.WindowFromPoint(point), 2);
                result["hit_window_id"] = hit.ToInt64().ToString(CultureInfo.InvariantCulture);
            }
            if (hwnd == IntPtr.Zero) return result;
            Win32.RECT rect;
            if (!Win32.GetWindowRect(hwnd, out rect)) return result;
            int length = Win32.GetWindowTextLength(hwnd);
            var title = new StringBuilder(length + 2);
            Win32.GetWindowText(hwnd, title, title.Capacity);
            result["window"] = new Dictionary<string, object> {
                { "id", hwnd.ToInt64().ToString(CultureInfo.InvariantCulture) }, { "title", title.ToString() },
                { "frame", Rect(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top) }
            };
            if ((int)pid != Int(args, "pid", 0)) return result;
            var window = AutomationElement.FromHandle(hwnd);
            if (window == null)
            {
                result["window"] = null;
                return result;
            }
            object pattern;
            if (window.TryGetCurrentPattern(WindowPattern.Pattern, out pattern)) result["modal"] = ((WindowPattern)pattern).Current.IsModal;
            if (window.Current.ClassName == "#32770") result["modal"] = true;
            var focus = AutomationElement.FocusedElement;
            if (focus != null && focus.Current.ProcessId == (int)pid)
            {
                bool password = false;
                try { password = focus.Current.IsPassword; } catch { }
                Dictionary<string, object> focused = new Dictionary<string, object> {
                    { "role", RoleOf(focus) ?? "" }, { "name", NameOf(focus) ?? "" },
                    { "automation_id", focus.Current.AutomationId }, { "protected", password }
                };
                if (password && HasPasswordText(focus)) focused["password_present"] = true;
                result["focused"] = focused;
            }
            return result;
        }

        private static string RoleOf(AutomationElement element)
        {
            try
            {
                string name = element.Current.ControlType.ProgrammaticName ?? "";
                if (name.StartsWith("ControlType.")) name = name.Substring("ControlType.".Length);
                return name.Length > 0 ? name + "Control" : null;
            }
            catch { return null; }
        }

        private static string NameOf(AutomationElement element)
        {
            try
            {
                string name = element.Current.Name;
                return string.IsNullOrWhiteSpace(name) ? null : name.Trim();
            }
            catch { return null; }
        }

        private static System.Windows.Rect RawFrameOf(AutomationElement element)
        {
            try
            {
                System.Windows.Rect r = element.Current.BoundingRectangle;
                if (r.IsEmpty || double.IsNaN(r.X) || double.IsNaN(r.Y) || double.IsInfinity(r.Width) || double.IsInfinity(r.Height) || r.Width <= 0 || r.Height <= 0)
                    return System.Windows.Rect.Empty;
                return r;
            }
            catch { return System.Windows.Rect.Empty; }
        }

        private static Dictionary<string, object> FrameOf(AutomationElement element)
        {
            System.Windows.Rect r = RawFrameOf(element);
            if (r.IsEmpty) return null;
            return Rect(r.X, r.Y, r.Width, r.Height);
        }

        private static string CleanInlineText(string value, int maxLen)
        {
            if (string.IsNullOrEmpty(value)) return "";
            string s = value.Replace("\r\n", " ").Replace("\n", " ").Replace("\r", " ").Replace("\t", " ").Trim();
            if (s.Length <= maxLen) return s;
            return s.Substring(0, maxLen);
        }

        private static readonly object AxTableLock = new object();
        private static readonly Dictionary<string, AxCachedTable> AxTables = new Dictionary<string, AxCachedTable>();
        private static readonly List<string> AxTableOrder = new List<string>();
        private const int AxTableMaxCount = 6;
        private static readonly TimeSpan AxTableTtl = TimeSpan.FromSeconds(30);

        private static readonly HashSet<string> WinTextRoles = new HashSet<string> {
            "EditControl", "DocumentControl", "ComboBoxControl"
        };

        private static readonly HashSet<string> WinActionableRoles = new HashSet<string> {
            "ButtonControl", "HyperlinkControl", "EditControl", "ComboBoxControl",
            "CheckBoxControl", "RadioButtonControl", "MenuItemControl", "TabItemControl",
            "SliderControl", "ListItemControl", "TreeItemControl", "DataItemControl",
            "SplitButtonControl", "DocumentControl", "SpinnerControl", "CalendarControl"
        };

        private static readonly HashSet<string> WinPrunableContainerRoles = new HashSet<string> {
            "PaneControl", "GroupControl", "ListControl", "TreeControl", "TableControl",
            "DataGridControl", "ToolBarControl", "TabControl", "CustomControl"
        };

        private static string StoreAxTable(int pid, string windowId, List<AxHandleItem> items)
        {
            string tableId = "ax_" + Guid.NewGuid().ToString("N").Substring(0, 12);
            Dictionary<int, AxCachedEntry> entries = new Dictionary<int, AxCachedEntry>();
            for (int i = 0; i < items.Count; i++)
            {
                AxCachedEntry entry = new AxCachedEntry();
                entry.Id = i + 1;
                entry.Element = items[i].Element;
                entry.Snapshot = items[i].Snapshot;
                entries[entry.Id] = entry;
            }
            DateTime now = DateTime.UtcNow;
            DateTime cutoff = now - AxTableTtl;
            lock (AxTableLock)
            {
                List<string> expired = new List<string>();
                foreach (KeyValuePair<string, AxCachedTable> kv in AxTables)
                {
                    if (kv.Value.CreatedAt <= cutoff) expired.Add(kv.Key);
                }
                foreach (string key in expired)
                {
                    AxTables.Remove(key);
                    AxTableOrder.Remove(key);
                }
                AxCachedTable table = new AxCachedTable();
                table.Id = tableId;
                table.Pid = pid;
                table.WindowId = windowId;
                table.CreatedAt = now;
                table.Entries = entries;
                AxTables[tableId] = table;
                AxTableOrder.Add(tableId);
                while (AxTableOrder.Count > AxTableMaxCount)
                {
                    string oldest = AxTableOrder[0];
                    AxTableOrder.RemoveAt(0);
                    AxTables.Remove(oldest);
                }
            }
            return tableId;
        }

        private static AxCachedEntry LookupAxEntry(string tableId, int id)
        {
            DateTime cutoff = DateTime.UtcNow - AxTableTtl;
            lock (AxTableLock)
            {
                AxCachedTable table;
                if (!AxTables.TryGetValue(tableId, out table)) return null;
                if (table.CreatedAt <= cutoff)
                {
                    AxTables.Remove(tableId);
                    AxTableOrder.Remove(tableId);
                    return null;
                }
                AxCachedEntry entry;
                if (table.Entries.TryGetValue(id, out entry)) return entry;
                return null;
            }
        }

        private static bool SafeCompareElements(AutomationElement a, AutomationElement b)
        {
            if (a == null || b == null) return false;
            try { return Automation.Compare(a, b); }
            catch { return false; }
        }

        private static bool MatchName(string query, string candidate)
        {
            string q = (query ?? "").Trim().ToLowerInvariant();
            if (q.Length == 0) return true;
            string c = (candidate ?? "").Trim().ToLowerInvariant();
            return c == q || c.StartsWith(q) || c.Contains(q);
        }

        private static Dictionary<string, object> Describe(AutomationElement element, string role, string name, Dictionary<string, object> frame)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["role"] = role ?? "";
            d["name"] = name ?? "";
            d["frame"] = frame;
            if (frame != null)
            {
                double x = Convert.ToDouble(frame["x"]), y = Convert.ToDouble(frame["y"]);
                double w = Convert.ToDouble(frame["width"]), h = Convert.ToDouble(frame["height"]);
                d["center"] = Point(x + w / 2, y + h / 2);
            }
            try
            {
                string automationId = element.Current.AutomationId;
                if (!string.IsNullOrEmpty(automationId)) d["automation_id"] = automationId;
                if (!element.Current.IsEnabled) d["enabled"] = false;
                if (element.Current.IsPassword && element.Current.ControlType == ControlType.Edit)
                {
                    d["protected"] = true;
                    if (HasPasswordText(element)) d["password_present"] = true;
                }
            }
            catch { }
            return d;
        }

        private static int Walk(AutomationElement root, string role, string name, DateTime deadline, int maxDepth, int maxNodes, List<object> results, ref bool truncated)
        {
            return Walk(root, 0, role, name, deadline, maxDepth, maxNodes, results, null, ref truncated);
        }

        private static int Walk(AutomationElement root, int pid, string role, string name, DateTime deadline, int maxDepth, int maxNodes, List<object> results, List<AxHandleItem> handles, ref bool truncated)
        {
            TreeWalker walker = TreeWalker.ControlViewWalker;
            Queue<KeyValuePair<AutomationElement, int>> queue = new Queue<KeyValuePair<AutomationElement, int>>();
            queue.Enqueue(new KeyValuePair<AutomationElement, int>(root, 0));
            int visited = 0;
            while (queue.Count > 0)
            {
                if (visited >= maxNodes || DateTime.UtcNow > deadline)
                {
                    truncated = true;
                    break;
                }
                KeyValuePair<AutomationElement, int> item = queue.Dequeue();
                AutomationElement element = item.Key;
                visited++;
                string elementRole = RoleOf(element);
                if (elementRole != null && (role == null || string.Equals(elementRole, role, StringComparison.OrdinalIgnoreCase)))
                {
                    string elementName = NameOf(element);
                    if (name == null || MatchName(name, elementName))
                    {
                        System.Windows.Rect rawFrame = RawFrameOf(element);
                        if (!rawFrame.IsEmpty)
                        {
                            Dictionary<string, object> frame = Rect(rawFrame.X, rawFrame.Y, rawFrame.Width, rawFrame.Height);
                            results.Add(Describe(element, elementRole, elementName, frame));
                            if (handles != null)
                            {
                                bool enabled = true;
                                string automationId = null;
                                try
                                {
                                    enabled = element.Current.IsEnabled;
                                    automationId = element.Current.AutomationId;
                                }
                                catch { }
                                AxElementSnapshot snap = new AxElementSnapshot();
                                snap.Pid = pid;
                                snap.Role = elementRole;
                                snap.Name = CleanInlineText(elementName, 80);
                                snap.AutomationId = automationId;
                                snap.Frame = rawFrame;
                                snap.Enabled = enabled;
                                snap.ProtectedField = IsPasswordEdit(element);
                                AxHandleItem handle = new AxHandleItem();
                                handle.Element = element;
                                handle.Snapshot = snap;
                                handles.Add(handle);
                            }
                        }
                    }
                }
                if (item.Value >= maxDepth) continue;
                try
                {
                    AutomationElement child = walker.GetFirstChild(element);
                    while (child != null)
                    {
                        queue.Enqueue(new KeyValuePair<AutomationElement, int>(child, item.Value + 1));
                        child = walker.GetNextSibling(child);
                    }
                }
                catch { }
            }
            return visited;
        }

        private static List<object> Dedupe(List<object> items)
        {
            HashSet<string> seen = new HashSet<string>();
            List<object> unique = new List<object>();
            foreach (object o in items)
            {
                Dictionary<string, object> d = (Dictionary<string, object>)o;
                Dictionary<string, object> c = d.ContainsKey("center") ? d["center"] as Dictionary<string, object> : null;
                string key = d["role"] + "|" + d["name"] + "|" + (c != null ? c["x"] + "," + c["y"] : "");
                if (seen.Add(key)) unique.Add(d);
            }
            return unique;
        }

        private static void DedupeWithHandles(List<object> items, List<AxHandleItem> handles, out List<object> uniqueItems, out List<AxHandleItem> uniqueHandles)
        {
            HashSet<string> seen = new HashSet<string>();
            uniqueItems = new List<object>();
            uniqueHandles = new List<AxHandleItem>();
            for (int i = 0; i < items.Count; i++)
            {
                Dictionary<string, object> d = (Dictionary<string, object>)items[i];
                Dictionary<string, object> c = d.ContainsKey("center") ? d["center"] as Dictionary<string, object> : null;
                string key = d["role"] + "|" + d["name"] + "|" + (c != null ? c["x"] + "," + c["y"] : "");
                if (seen.Add(key))
                {
                    uniqueItems.Add(d);
                    if (handles != null && i < handles.Count) uniqueHandles.Add(handles[i]);
                }
            }
        }

        private static Dictionary<string, object> UiFind(Dictionary<string, object> a)
        {
            int pid = Int(a, "pid", 0);
            if (pid == Process.GetCurrentProcess().Id)
            {
                throw new WorkerException("self_target", "Refusing to read this worker's own UI for ui.find. Target the other app instead.");
            }
            string role = Str(a, "role");
            string name = Str(a, "name");
            string windowTitle = Str(a, "window_title");
            DateTime deadline = DateTime.UtcNow.AddSeconds(Math.Max(0.5, Num(a, "timeout", 5)));
            int maxDepth = Int(a, "max_depth", 15), maxNodes = Int(a, "max_nodes", 8000);
            List<object> results = new List<object>();
            List<AxHandleItem> handles = new List<AxHandleItem>();
            bool truncated = false;
            int visited = 0, roots = 0;
            string wantedTitle = windowTitle == null ? null : windowTitle.Trim().ToLowerInvariant();
            foreach (WindowInfo w in TopWindows())
            {
                if (w.Pid != pid) continue;
                if (wantedTitle != null && !(w.Title ?? "").ToLowerInvariant().Contains(wantedTitle)) continue;
                AutomationElement root;
                try { root = AutomationElement.FromHandle(w.Hwnd); }
                catch { continue; }
                if (root == null) continue;
                roots++;
                visited += Walk(root, pid, role, name, deadline, maxDepth, Math.Max(1, maxNodes - visited), results, handles, ref truncated);
                if (truncated) break;
            }
            List<object> uniqueMatches;
            List<AxHandleItem> uniqueHandles;
            DedupeWithHandles(results, handles, out uniqueMatches, out uniqueHandles);
            string tableId = null;
            if (uniqueHandles.Count > 0)
            {
                tableId = StoreAxTable(pid, null, uniqueHandles);
                int count = Math.Min(uniqueMatches.Count, uniqueHandles.Count);
                for (int i = 0; i < count; i++)
                {
                    ((Dictionary<string, object>)uniqueMatches[i])["ref_id"] = i + 1;
                }
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["matches"] = uniqueMatches;
            d["visited"] = visited;
            d["roots"] = roots;
            d["truncated"] = truncated;
            if (tableId != null) d["table_id"] = tableId;
            return d;
        }

        private class SingleWindowTarget
        {
            public AutomationElement Window;
            public string Id;
            public string Title;
            public System.Windows.Rect Frame;
        }

        private class SnapshotCandidate
        {
            public AutomationElement Element;
            public AxElementSnapshot Snapshot;
            public Dictionary<string, object> Obj;
            public bool Actionable;
            public bool Enabled;
            public int RowKey;
            public double XKey;
        }

        private static SingleWindowTarget ResolveSingleWindow(int pid, string windowId, string windowTitle, System.Windows.Rect requestedFrame)
        {
            if (!string.IsNullOrEmpty(windowId))
            {
                long handleVal;
                if (long.TryParse(windowId, NumberStyles.Integer, CultureInfo.InvariantCulture, out handleVal) && handleVal != 0)
                {
                    IntPtr hwnd = new IntPtr(handleVal);
                    if (Win32.IsWindowVisible(hwnd))
                    {
                        uint wpid;
                        Win32.GetWindowThreadProcessId(hwnd, out wpid);
                        if ((int)wpid == pid)
                        {
                            Win32.RECT r;
                            if (Win32.GetWindowRect(hwnd, out r) && r.Right > r.Left && r.Bottom > r.Top)
                            {
                                AutomationElement root = null;
                                try { root = AutomationElement.FromHandle(hwnd); } catch { }
                                if (root != null)
                                {
                                    int len = Win32.GetWindowTextLength(hwnd);
                                    StringBuilder sb = new StringBuilder(len + 2);
                                    Win32.GetWindowText(hwnd, sb, sb.Capacity);
                                    SingleWindowTarget target = new SingleWindowTarget();
                                    target.Window = root;
                                    target.Id = handleVal.ToString(CultureInfo.InvariantCulture);
                                    target.Title = sb.ToString();
                                    target.Frame = new System.Windows.Rect(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
                                    return target;
                                }
                            }
                        }
                    }
                }
            }

            List<WindowInfo> appWins = new List<WindowInfo>();
            foreach (WindowInfo w in TopWindows())
            {
                if (w.Pid != pid || w.Minimized) continue;
                int ww = w.Rect.Right - w.Rect.Left;
                int wh = w.Rect.Bottom - w.Rect.Top;
                if (ww <= 0 || wh <= 0) continue;
                appWins.Add(w);
            }
            if (appWins.Count == 0) return null;

            WindowInfo chosen = null;
            if (!string.IsNullOrEmpty(windowTitle))
            {
                string wanted = windowTitle.Trim().ToLowerInvariant();
                foreach (WindowInfo w in appWins)
                {
                    if ((w.Title ?? "").ToLowerInvariant().Contains(wanted))
                    {
                        chosen = w;
                        break;
                    }
                }
            }
            if (chosen == null)
            {
                IntPtr fg = Win32.GetForegroundWindow();
                foreach (WindowInfo w in appWins)
                {
                    if (w.Hwnd == fg) { chosen = w; break; }
                }
            }
            if (chosen == null && !requestedFrame.IsEmpty)
            {
                double bestDist = double.MaxValue;
                foreach (WindowInfo w in appWins)
                {
                    double dist = Math.Abs(w.Rect.Left - requestedFrame.X) + Math.Abs(w.Rect.Top - requestedFrame.Y)
                        + Math.Abs((w.Rect.Right - w.Rect.Left) - requestedFrame.Width)
                        + Math.Abs((w.Rect.Bottom - w.Rect.Top) - requestedFrame.Height);
                    if (dist < bestDist)
                    {
                        bestDist = dist;
                        chosen = w;
                    }
                }
            }
            if (chosen == null) chosen = appWins[0];

            AutomationElement chosenRoot = null;
            try { chosenRoot = AutomationElement.FromHandle(chosen.Hwnd); } catch { }
            if (chosenRoot == null) return null;

            SingleWindowTarget resolved = new SingleWindowTarget();
            resolved.Window = chosenRoot;
            resolved.Id = chosen.Hwnd.ToInt64().ToString(CultureInfo.InvariantCulture);
            resolved.Title = chosen.Title ?? "";
            resolved.Frame = new System.Windows.Rect(chosen.Rect.Left, chosen.Rect.Top, chosen.Rect.Right - chosen.Rect.Left, chosen.Rect.Bottom - chosen.Rect.Top);
            return resolved;
        }

        private static bool HasInteractivePattern(AutomationElement el)
        {
            object pattern;
            try
            {
                if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return true;
                if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) return true;
                if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) return true;
                if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) return true;
            }
            catch { }
            return false;
        }

        private static string ReadSnapshotValue(AutomationElement el, string role, bool secure)
        {
            if (secure) return "";
            if (role == "EditControl" || role == "ComboBoxControl" || role == "DocumentControl")
            {
                return CleanInlineText(ReadValue(el), 60);
            }
            object pattern;
            if (role == "CheckBoxControl" || role == "RadioButtonControl")
            {
                try
                {
                    if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pattern) && pattern != null)
                    {
                        ToggleState st = ((TogglePattern)pattern).Current.ToggleState;
                        if (st == ToggleState.On) return "on";
                        if (st == ToggleState.Off) return "off";
                        return "indeterminate";
                    }
                    if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern) && pattern != null)
                    {
                        return ((SelectionItemPattern)pattern).Current.IsSelected ? "selected" : "";
                    }
                }
                catch { }
            }
            if (role == "SliderControl")
            {
                try
                {
                    if (el.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern) && pattern != null)
                    {
                        return Math.Round(((RangeValuePattern)pattern).Current.Value, 2).ToString(CultureInfo.InvariantCulture);
                    }
                }
                catch { }
            }
            return "";
        }

        private static Dictionary<string, object> UiSnapshot(Dictionary<string, object> a)
        {
            DateTime started = DateTime.UtcNow;
            int pid = Int(a, "pid", 0);
            if (pid <= 0) throw new WorkerException("invalid_arguments", "pid is required");
            if (pid == Process.GetCurrentProcess().Id)
            {
                throw new WorkerException("self_target", "Refusing to read this worker's own UI for ui.snapshot. Target the other app instead.");
            }

            string windowId = Str(a, "window_id");
            string windowTitle = Str(a, "window_title");
            System.Windows.Rect requestedFrame = System.Windows.Rect.Empty;
            object[] wfArr = Arr(a, "window_frame");
            if (wfArr != null && wfArr.Length == 4)
            {
                double wx = Convert.ToDouble(wfArr[0], CultureInfo.InvariantCulture);
                double wy = Convert.ToDouble(wfArr[1], CultureInfo.InvariantCulture);
                double ww = Convert.ToDouble(wfArr[2], CultureInfo.InvariantCulture);
                double wh = Convert.ToDouble(wfArr[3], CultureInfo.InvariantCulture);
                if (ww > 0 && wh > 0) requestedFrame = new System.Windows.Rect(wx, wy, ww, wh);
            }

            SingleWindowTarget targetWin = ResolveSingleWindow(pid, windowId, windowTitle, requestedFrame);
            if (targetWin == null)
            {
                Dictionary<string, object> empty = new Dictionary<string, object>();
                empty["single_window"] = false;
                empty["pid"] = pid;
                empty["elements"] = new List<object>();
                empty["total_found"] = 0;
                empty["visited"] = 0;
                empty["truncated"] = false;
                empty["duration_ms"] = (int)Math.Round((DateTime.UtcNow - started).TotalMilliseconds);
                return empty;
            }

            System.Windows.Rect clipFrame = !requestedFrame.IsEmpty ? requestedFrame : targetWin.Frame;
            System.Windows.Rect expandedClip = new System.Windows.Rect(
                clipFrame.X - 4, clipFrame.Y - 4, clipFrame.Width + 8, clipFrame.Height + 8);
            int maxElements = Math.Max(1, Math.Min(150, Int(a, "max_elements", 100)));
            int maxNodes = Math.Max(100, Math.Min(4000, Int(a, "max_nodes", 2500)));
            int maxDepth = Math.Max(4, Math.Min(18, Int(a, "max_depth", 14)));
            double timeoutS = Math.Max(0.05, Math.Min(2.0, Num(a, "timeout", 0.25)));
            DateTime deadline = started.AddSeconds(timeoutS);

            AutomationElement focusedEl = null;
            try { focusedEl = AutomationElement.FocusedElement; } catch { }

            TreeWalker walker = TreeWalker.ControlViewWalker;
            Queue<KeyValuePair<AutomationElement, int>> queue = new Queue<KeyValuePair<AutomationElement, int>>();
            queue.Enqueue(new KeyValuePair<AutomationElement, int>(targetWin.Window, 0));
            int visited = 0;
            bool truncated = false;
            HashSet<string> seenKeys = new HashSet<string>();
            List<SnapshotCandidate> candidates = new List<SnapshotCandidate>();
            int candidateCap = maxElements * 3;

            while (queue.Count > 0)
            {
                if (visited >= maxNodes || DateTime.UtcNow > deadline || candidates.Count >= candidateCap)
                {
                    if (queue.Count > 0) truncated = true;
                    break;
                }
                KeyValuePair<AutomationElement, int> item = queue.Dequeue();
                AutomationElement el = item.Key;
                int depth = item.Value;
                visited++;

                string role = RoleOf(el) ?? "";
                bool secure = IsPasswordEdit(el);
                System.Windows.Rect frame = RawFrameOf(el);

                if (!frame.IsEmpty && WinPrunableContainerRoles.Contains(role) && !expandedClip.IntersectsWith(frame))
                {
                    continue;
                }

                bool isActionableRole = WinActionableRoles.Contains(role);
                bool isFocused = focusedEl != null && SafeCompareElements(focusedEl, el);

                if (!frame.IsEmpty)
                {
                    double cx = frame.X + frame.Width / 2.0;
                    double cy = frame.Y + frame.Height / 2.0;
                    if (expandedClip.Contains(new System.Windows.Point(cx, cy)))
                    {
                        string displayName = CleanInlineText(NameOf(el), 80);
                        string automationId = CleanInlineText(PropString(el, AutomationElement.AutomationIdProperty.Id), 60);
                        bool includeActionable = isActionableRole || secure;
                        bool patternFallback = !includeActionable && !string.IsNullOrEmpty(displayName)
                            && role != "WindowControl" && role != "PaneControl" && role != "GroupControl"
                            && HasInteractivePattern(el);
                        bool isActionable = includeActionable || patternFallback;

                        if (isActionable)
                        {
                            string valueStr = ReadSnapshotValue(el, role, secure);
                            if (!string.IsNullOrEmpty(displayName) || !string.IsNullOrEmpty(valueStr) || !string.IsNullOrEmpty(automationId) || WinTextRoles.Contains(role) || secure)
                            {
                                bool enabled = true;
                                try { enabled = el.Current.IsEnabled; } catch { }
                                string dedupeKey = role + "|" + displayName + "|" + (int)Math.Round(cx) + "|" + (int)Math.Round(cy);
                                if (seenKeys.Add(dedupeKey))
                                {
                                    Dictionary<string, object> obj = new Dictionary<string, object>();
                                    obj["role"] = role;
                                    obj["name"] = displayName;
                                    obj["center"] = Point(cx, cy);
                                    obj["frame"] = Rect(frame.X, frame.Y, frame.Width, frame.Height);
                                    if (!string.IsNullOrEmpty(valueStr) && valueStr != displayName) obj["value"] = valueStr;
                                    if (!string.IsNullOrEmpty(automationId)) obj["automation_id"] = automationId;
                                    if (!enabled) obj["enabled"] = false;
                                    if (isFocused) obj["focused"] = true;
                                    if (secure)
                                    {
                                        obj["protected"] = true;
                                        if (HasPasswordText(el)) obj["password_present"] = true;
                                    }
                                    AxElementSnapshot snap = new AxElementSnapshot();
                                    snap.Pid = pid;
                                    snap.Role = role;
                                    snap.Name = displayName;
                                    snap.AutomationId = string.IsNullOrEmpty(automationId) ? null : automationId;
                                    snap.Frame = frame;
                                    snap.Enabled = enabled;
                                    snap.ProtectedField = secure;

                                    SnapshotCandidate cand = new SnapshotCandidate();
                                    cand.Element = el;
                                    cand.Snapshot = snap;
                                    cand.Obj = obj;
                                    cand.Actionable = isActionable;
                                    cand.Enabled = enabled;
                                    cand.RowKey = (int)Math.Round(cy / 8.0);
                                    cand.XKey = cx;
                                    candidates.Add(cand);
                                }
                            }
                        }
                    }
                }

                if (secure) continue;
                if (depth < maxDepth)
                {
                    try
                    {
                        AutomationElement child = walker.GetFirstChild(el);
                        while (child != null)
                        {
                            queue.Enqueue(new KeyValuePair<AutomationElement, int>(child, depth + 1));
                            child = walker.GetNextSibling(child);
                        }
                    }
                    catch { }
                }
            }

            candidates.Sort(delegate (SnapshotCandidate l, SnapshotCandidate r)
            {
                if (l.Enabled != r.Enabled) return l.Enabled ? -1 : 1;
                if (l.Actionable != r.Actionable) return l.Actionable ? -1 : 1;
                if (l.RowKey != r.RowKey) return l.RowKey.CompareTo(r.RowKey);
                return l.XKey.CompareTo(r.XKey);
            });

            int totalFound = candidates.Count;
            int outCount = Math.Min(totalFound, maxElements);
            if (totalFound > outCount) truncated = true;

            List<AxHandleItem> handleItems = new List<AxHandleItem>(outCount);
            List<object> elementsOut = new List<object>(outCount);
            for (int i = 0; i < outCount; i++)
            {
                SnapshotCandidate c = candidates[i];
                AxHandleItem hi = new AxHandleItem();
                hi.Element = c.Element;
                hi.Snapshot = c.Snapshot;
                handleItems.Add(hi);
                c.Obj["id"] = i + 1;
                elementsOut.Add(c.Obj);
            }

            string tableId = StoreAxTable(pid, targetWin.Id, handleItems);
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["single_window"] = true;
            result["table_id"] = tableId;
            result["pid"] = pid;
            result["window_id"] = targetWin.Id;
            result["window_title"] = targetWin.Title;
            result["window_frame"] = Rect(clipFrame.X, clipFrame.Y, clipFrame.Width, clipFrame.Height);
            result["elements"] = elementsOut;
            result["total_found"] = totalFound;
            result["visited"] = visited;
            result["truncated"] = truncated;
            result["duration_ms"] = (int)Math.Round((DateTime.UtcNow - started).TotalMilliseconds);
            return result;
        }

        private static string NormalizeInsertText(string s)
        {
            if (s == null) return "";
            return s.Replace("\r\n", "\n").Replace("\r", "\n").Replace('\u00A0', ' ');
        }

        private static int OccurrenceCount(string needle, string haystack)
        {
            if (string.IsNullOrEmpty(needle) || string.IsNullOrEmpty(haystack)) return 0;
            int count = 0, index = 0;
            while (index < haystack.Length)
            {
                int found = haystack.IndexOf(needle, index, StringComparison.Ordinal);
                if (found < 0) break;
                count++;
                index = found + needle.Length;
            }
            return count;
        }

        private static bool DidValueInsert(string text, string before, string after)
        {
            string normText = NormalizeInsertText(text);
            if (normText.Length == 0) return false;
            string normBefore = NormalizeInsertText(before);
            string normAfter = NormalizeInsertText(after);
            if (normAfter == normBefore || !normAfter.Contains(normText)) return false;
            if (normBefore.Contains(normText))
            {
                return OccurrenceCount(normText, normAfter) > OccurrenceCount(normText, normBefore);
            }
            return true;
        }

        private static bool TryNativeInsertText(AutomationElement element, string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            object pattern;
            if (!element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) || pattern == null) return false;
            ValuePattern vp = (ValuePattern)pattern;
            try
            {
                if (vp.Current.IsReadOnly) return false;
            }
            catch { return false; }

            string before = ReadValue(element) ?? "";
            string nextValue = ((before == "\n" || before == "\r\n") && !text.StartsWith("\n", StringComparison.Ordinal))
                ? text
                : (before + text);
            if (!RunBounded(delegate () { vp.SetValue(nextValue); }, 1500)) return false;
            for (int attempt = 0; attempt <= 12; attempt++)
            {
                string after = ReadValue(element) ?? "";
                if (DidValueInsert(text, before, after)) return true;
                if (attempt < 12) Thread.Sleep(10);
            }
            return false;
        }

        private static Dictionary<string, object> TryNativePressElement(AutomationElement start)
        {
            AutomationElement element = start;
            TreeWalker walker = TreeWalker.ControlViewWalker;
            for (int depth = 0; element != null && depth < 3; depth++)
            {
                object pattern;
                try
                {
                    if (element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern) && pattern != null)
                    {
                        InvokePattern invoke = (InvokePattern)pattern;
                        if (RunBounded(delegate () { invoke.Invoke(); }, 1500)) return AccessibilityDelivery("Invoke", element);
                        return null;
                    }
                    if (element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern) && pattern != null)
                    {
                        TogglePattern toggle = (TogglePattern)pattern;
                        if (RunBounded(delegate () { toggle.Toggle(); }, 1500)) return AccessibilityDelivery("Toggle", element);
                        return null;
                    }
                    if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern) && pattern != null)
                    {
                        SelectionItemPattern item = (SelectionItemPattern)pattern;
                        if (RunBounded(delegate () { item.Select(); }, 1500)) return AccessibilityDelivery("Select", element);
                        return null;
                    }
                    if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern) && pattern != null)
                    {
                        ExpandCollapsePattern expand = (ExpandCollapsePattern)pattern;
                        bool collapsed = expand.Current.ExpandCollapseState == ExpandCollapseState.Collapsed;
                        if (RunBounded(delegate () { if (collapsed) expand.Expand(); else expand.Collapse(); }, 1500))
                        {
                            return AccessibilityDelivery(collapsed ? "Expand" : "Collapse", element);
                        }
                        return null;
                    }
                }
                catch { return null; }
                try { element = walker.GetParent(element); }
                catch { element = null; }
                if (element == AutomationElement.RootElement) break;
            }
            return null;
        }

        private static Dictionary<string, object> UiActRef(Dictionary<string, object> a)
        {
            string tableId = Str(a, "table_id");
            int refId = Int(a, "id", 0);
            if (string.IsNullOrEmpty(tableId) || refId < 1)
            {
                throw new WorkerException("invalid_arguments", "table_id and positive id are required.");
            }
            string action = Str(a, "action") ?? "press";
            string button = Str(a, "button") ?? "left";
            int clicks = Math.Max(1, Math.Min(3, Int(a, "clicks", 1)));
            bool borrow = Bool(a, "borrow_pointer", false);
            bool submit = Bool(a, "submit", false);

            AxCachedEntry entry = LookupAxEntry(tableId, refId);
            if (entry == null)
            {
                throw new WorkerException("stale_target", "AX element table '" + tableId + "' expired or ref #" + refId + " not found; re-observe the window.");
            }
            AxElementSnapshot snap = entry.Snapshot;
            if (snap.Pid == Process.GetCurrentProcess().Id)
            {
                throw new WorkerException("self_target", "Refusing to act on this worker's own UI.");
            }

            int livePid = 0;
            try { livePid = entry.Element.Current.ProcessId; }
            catch { throw new WorkerException("stale_target", "Element #" + refId + " is no longer available."); }
            if (livePid != snap.Pid)
            {
                throw new WorkerException("stale_target", "Element #" + refId + " no longer belongs to pid " + snap.Pid + ".");
            }

            string liveRole = RoleOf(entry.Element);
            if (string.IsNullOrEmpty(liveRole) || liveRole != snap.Role)
            {
                throw new WorkerException("stale_target", "Element #" + refId + " role changed or element disappeared.");
            }

            System.Windows.Rect liveFrame = RawFrameOf(entry.Element);
            if (liveFrame.IsEmpty)
            {
                throw new WorkerException("stale_target", "Element #" + refId + " has no valid on-screen frame.");
            }

            double liveCx = liveFrame.X + liveFrame.Width / 2.0;
            double liveCy = liveFrame.Y + liveFrame.Height / 2.0;
            double snapCx = snap.Frame.X + snap.Frame.Width / 2.0;
            double snapCy = snap.Frame.Y + snap.Frame.Height / 2.0;
            double drift = Math.Sqrt((liveCx - snapCx) * (liveCx - snapCx) + (liveCy - snapCy) * (liveCy - snapCy));
            double maxDrift = Math.Max(16.0, 16.0 * MonitorScaleAt(liveCx, liveCy));
            if (drift > maxDrift)
            {
                throw new WorkerException("stale_target", "Element #" + refId + " moved by " + (int)Math.Round(drift) + "px since snapshot.");
            }

            string liveName = CleanInlineText(NameOf(entry.Element), 80);
            if (!string.IsNullOrEmpty(snap.Name) && !string.IsNullOrEmpty(liveName) && liveName != snap.Name)
            {
                throw new WorkerException("stale_target", "Element #" + refId + " label changed from '" + snap.Name + "' to '" + liveName + "'.");
            }

            bool liveEnabled = true;
            try { liveEnabled = entry.Element.Current.IsEnabled; } catch { }
            if (action != "focus" && !liveEnabled)
            {
                throw new WorkerException("element_disabled", "Element #" + refId + " is disabled.");
            }

            Dictionary<string, object> frameObj = Rect(liveFrame.X, liveFrame.Y, liveFrame.Width, liveFrame.Height);
            Dictionary<string, object> centerObj = Point(liveCx, liveCy);
            Dictionary<string, object> elemDesc = Describe(entry.Element, liveRole, string.IsNullOrEmpty(liveName) ? snap.Name : liveName, frameObj);

            if (action == "focus")
            {
                if (!borrow && RunBounded(delegate () { entry.Element.SetFocus(); }, 1200))
                {
                    Dictionary<string, object> ok = new Dictionary<string, object>();
                    ok["acted"] = "focus";
                    ok["ref_id"] = refId;
                    ok["table_id"] = tableId;
                    ok["center"] = centerObj;
                    ok["target"] = elemDesc;
                    ok["delivery"] = AccessibilityDelivery("SetFocus", entry.Element);
                    return ok;
                }
                Dictionary<string, object> clickArgs = new Dictionary<string, object>();
                clickArgs["x"] = liveCx;
                clickArgs["y"] = liveCy;
                clickArgs["button"] = "left";
                clickArgs["clicks"] = 1;
                clickArgs["delivery"] = "borrow";
                Dictionary<string, object> fb = InputClickAt(clickArgs);
                Dictionary<string, object> del = fb.ContainsKey("delivery") ? fb["delivery"] as Dictionary<string, object> : null;
                if (del != null && !borrow) del["fallback_from"] = "accessibility";
                fb["acted"] = "focus";
                fb["ref_id"] = refId;
                fb["table_id"] = tableId;
                fb["center"] = centerObj;
                fb["target"] = elemDesc;
                return fb;
            }

            if (action == "type")
            {
                string text = Str(a, "text");
                if (string.IsNullOrEmpty(text))
                {
                    throw new WorkerException("invalid_arguments", "action=type requires non-empty text.");
                }
                if (snap.ProtectedField || IsPasswordEdit(entry.Element))
                {
                    throw new WorkerException("protected_field", "Refusing to type into protected password field #" + refId + "; use computer_handoff.");
                }
                RunBounded(delegate () { entry.Element.SetFocus(); }, 800);
                if (!borrow && TryNativeInsertText(entry.Element, text))
                {
                    Dictionary<string, object> ok = new Dictionary<string, object>();
                    ok["acted"] = "type";
                    ok["ref_id"] = refId;
                    ok["table_id"] = tableId;
                    ok["typed"] = text;
                    ok["submitted"] = false;
                    ok["needs_submit_key"] = submit;
                    ok["center"] = centerObj;
                    ok["target"] = elemDesc;
                    ok["delivery"] = AccessibilityDelivery("ValuePattern", entry.Element);
                    return ok;
                }
                Dictionary<string, object> fbReq = new Dictionary<string, object>();
                fbReq["acted"] = "type";
                fbReq["ref_id"] = refId;
                fbReq["table_id"] = tableId;
                fbReq["fallback_required"] = true;
                fbReq["center"] = centerObj;
                fbReq["target"] = elemDesc;
                Dictionary<string, object> del = new Dictionary<string, object>();
                del["mode"] = "fallback_required";
                del["pid"] = snap.Pid;
                fbReq["delivery"] = del;
                return fbReq;
            }

            // Default action: "press"
            if (!borrow && clicks == 1 && button == "left")
            {
                if (WinTextRoles.Contains(liveRole))
                {
                    if (RunBounded(delegate () { entry.Element.SetFocus(); }, 1200))
                    {
                        Dictionary<string, object> ok = new Dictionary<string, object>();
                        ok["acted"] = "press";
                        ok["ref_id"] = refId;
                        ok["table_id"] = tableId;
                        ok["clicked"] = centerObj;
                        ok["center"] = centerObj;
                        ok["clicks"] = 1;
                        ok["target"] = elemDesc;
                        ok["delivery"] = AccessibilityDelivery("SetFocus", entry.Element);
                        return ok;
                    }
                }
                else
                {
                    Dictionary<string, object> pressed = TryNativePressElement(entry.Element);
                    if (pressed != null)
                    {
                        Dictionary<string, object> ok = new Dictionary<string, object>();
                        ok["acted"] = "press";
                        ok["ref_id"] = refId;
                        ok["table_id"] = tableId;
                        ok["clicked"] = centerObj;
                        ok["center"] = centerObj;
                        ok["clicks"] = 1;
                        ok["target"] = elemDesc;
                        ok["delivery"] = pressed;
                        return ok;
                    }
                }
            }

            Dictionary<string, object> fallbackArgs = new Dictionary<string, object>();
            fallbackArgs["x"] = liveCx;
            fallbackArgs["y"] = liveCy;
            fallbackArgs["button"] = button;
            fallbackArgs["clicks"] = clicks;
            fallbackArgs["delivery"] = "borrow";
            Dictionary<string, object> fallback = InputClickAt(fallbackArgs);
            Dictionary<string, object> fdel = fallback.ContainsKey("delivery") ? fallback["delivery"] as Dictionary<string, object> : null;
            if (fdel != null && !borrow) fdel["fallback_from"] = "accessibility";
            fallback["acted"] = "press";
            fallback["ref_id"] = refId;
            fallback["table_id"] = tableId;
            fallback["center"] = centerObj;
            fallback["target"] = elemDesc;
            return fallback;
        }

        private static Dictionary<string, object> Dock(string name)
        {
            List<object> icons = new List<object>();
            bool truncated = false;
            foreach (WindowInfo w in TopWindows())
            {
                if (w.ClassName != "Shell_TrayWnd" && w.ClassName != "Shell_SecondaryTrayWnd") continue;
                AutomationElement root;
                try { root = AutomationElement.FromHandle(w.Hwnd); }
                catch { continue; }
                List<object> hits = new List<object>();
                Walk(root, "ButtonControl", name, DateTime.UtcNow.AddSeconds(5), 8, 8000, hits, ref truncated);
                foreach (object o in hits)
                {
                    Dictionary<string, object> hit = (Dictionary<string, object>)o;
                    if (Convert.ToString(hit["name"]).Length > 0) icons.Add(hit);
                }
            }
            List<object> unique = Dedupe(icons);
            unique.Sort(delegate (object l, object r)
            {
                double lx = Convert.ToDouble(((Dictionary<string, object>)((Dictionary<string, object>)l)["center"])["x"]);
                double rx = Convert.ToDouble(((Dictionary<string, object>)((Dictionary<string, object>)r)["center"])["x"]);
                return lx.CompareTo(rx);
            });
            return Wrap("icons", unique);
        }

        private static Dictionary<string, object> Menubar(string menu)
        {
            IntPtr hwnd = Win32.GetForegroundWindow();
            if (hwnd == IntPtr.Zero) throw new WorkerException("not_found", "No foreground window.");
            AutomationElement root = AutomationElement.FromHandle(hwnd);
            List<object> hits = new List<object>();
            bool truncated = false;
            Walk(root, "MenuItemControl", null, DateTime.UtcNow.AddSeconds(5), 6, 8000, hits, ref truncated);
            List<object> items = new List<object>();
            foreach (object o in hits)
            {
                Dictionary<string, object> hit = (Dictionary<string, object>)o;
                string itemName = Convert.ToString(hit["name"]);
                if (itemName.Length == 0) continue;
                if (!string.IsNullOrEmpty(menu) && !itemName.ToLowerInvariant().Contains(menu.ToLowerInvariant())) continue;
                Dictionary<string, object> item = new Dictionary<string, object>();
                item["menu"] = itemName;
                item["frame"] = hit["frame"];
                item["center"] = hit["center"];
                items.Add(item);
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["app_pid"] = ForegroundPid();
            d["items"] = items;
            return d;
        }

        private static Dictionary<string, object> HitTest(double x, double y)
        {
            AutomationElement element;
            try { element = AutomationElement.FromPoint(new System.Windows.Point(x, y)); }
            catch (Exception error) { throw new WorkerException("not_found", "No accessible element at (" + x + ", " + y + "): " + error.Message); }
            if (element == null) throw new WorkerException("not_found", "No accessible element at (" + x + ", " + y + ").");
            string windowTitle = null;
            try
            {
                TreeWalker walker = TreeWalker.ControlViewWalker;
                AutomationElement current = element;
                AutomationElement parent = walker.GetParent(current);
                while (parent != null && parent != AutomationElement.RootElement)
                {
                    current = parent;
                    parent = walker.GetParent(current);
                }
                windowTitle = NameOf(current);
            }
            catch { }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["element"] = Describe(element, RoleOf(element), NameOf(element), FrameOf(element));
            d["window_title"] = windowTitle;
            try { d["pid"] = element.Current.ProcessId; } catch { }
            return d;
        }

        // ---------------------------------------------------------------- password

        const int PasswordFieldLimit = 32;
        const int LegacyValuePropertyId = 30093;
        const int ValuePropertyId = 30045;
        const int AriaPropertiesPropertyId = 30102;
        const int LandmarkTypePropertyId = 30157;
        const int FormLandmarkTypeId = 80001;
        static readonly Guid WintrustVerify = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
        static readonly object PasswordLock = new object();
        static Dictionary<string, PasswordBinding> PasswordFields = new Dictionary<string, PasswordBinding>();

        [DllImport("wintrust.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
        static extern int WinVerifyTrust(IntPtr hwnd, [MarshalAs(UnmanagedType.LPStruct)] Guid action, WinTrustData data);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        class WinTrustFileInfo
        {
            public uint StructSize;
            public IntPtr PathPtr;
            public IntPtr File;
            public IntPtr KnownSubject;

            public WinTrustFileInfo(string path)
            {
                StructSize = (uint)Marshal.SizeOf(typeof(WinTrustFileInfo));
                PathPtr = Marshal.StringToCoTaskMemUni(path);
            }

            public void Free()
            {
                if (PathPtr == IntPtr.Zero) return;
                Marshal.FreeCoTaskMem(PathPtr);
                PathPtr = IntPtr.Zero;
            }
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        class WinTrustData
        {
            public uint StructSize;
            public IntPtr PolicyCallbackData;
            public IntPtr SIPClientData;
            public uint UIChoice;
            public uint RevocationChecks;
            public uint UnionChoice;
            public IntPtr FileInfoPtr;
            public uint StateAction;
            public IntPtr StateData;
            public IntPtr URLReference;
            public uint ProvFlags;
            public uint UIContext;

            public WinTrustData(IntPtr fileInfo)
            {
                StructSize = (uint)Marshal.SizeOf(typeof(WinTrustData));
                UIChoice = 2;
                UnionChoice = 1;
                FileInfoPtr = fileInfo;
                StateAction = 1;
                ProvFlags = 0x1000;
            }
        }

        class PasswordContext
        {
            public AutomationElement Window;
            public string Origin;
            public AutomationElement LoginScope;
        }

        class WebLogin
        {
            public string Origin;
            public AutomationElement AccountField;
            public string Account;
        }

        class PasswordBinding
        {
            public AutomationElement Element;
            public AutomationElement Window;
            public string Origin;
            public string LoginOrigin;
            public int Pid;
            public long StartTicks;
            public DateTime Expires;
        }

        public static string FieldToken(string value)
        {
            if (string.IsNullOrEmpty(value)) return "";
            StringBuilder builder = new StringBuilder(value.Length);
            foreach (char c in value.ToLowerInvariant())
            {
                if (char.IsLetterOrDigit(c)) builder.Append(c);
            }
            return builder.ToString();
        }

        public static string WebOrigin(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return null;
            Uri uri;
            if (!Uri.TryCreate(raw.Trim(), UriKind.Absolute, out uri)) return null;
            string scheme = uri.Scheme.ToLowerInvariant();
            if (scheme != "https" && scheme != "http") return null;
            if (!string.IsNullOrEmpty(uri.UserInfo)) return null;
            if (string.IsNullOrEmpty(uri.Host)) return null;
            string host = uri.IdnHost.ToLowerInvariant();
            if (host.IndexOf(':') >= 0) host = "[" + host + "]";
            string origin = scheme + "://" + host;
            if (!uri.IsDefaultPort) origin += ":" + uri.Port.ToString(CultureInfo.InvariantCulture);
            return origin;
        }

        static bool PublisherIs(string subject, string organization)
        {
            if (string.IsNullOrEmpty(subject)) return false;
            if (subject.IndexOf("O=\"" + organization + "\"", StringComparison.OrdinalIgnoreCase) >= 0) return true;
            string token = "O=" + organization;
            int index = 0;
            while (index < subject.Length)
            {
                int found = subject.IndexOf(token, index, StringComparison.OrdinalIgnoreCase);
                if (found < 0) return false;
                int end = found + token.Length;
                if (end >= subject.Length || subject[end] == ',' || subject[end] == ';') return true;
                index = end;
            }
            return false;
        }

        public static bool TrustedBrowserPublisher(string path, string subject, bool signatureTrusted)
        {
            if (!signatureTrusted || string.IsNullOrEmpty(path) || string.IsNullOrEmpty(subject)) return false;
            string file = Path.GetFileName(path);
            if (file.Equals("chrome.exe", StringComparison.OrdinalIgnoreCase))
                return PublisherIs(subject, "Google LLC") || PublisherIs(subject, "Google Inc");
            if (file.Equals("msedge.exe", StringComparison.OrdinalIgnoreCase))
                return PublisherIs(subject, "Microsoft Corporation");
            return false;
        }

        public static bool PasswordLabelAllowed(string automationId, string name, string help, string aria)
        {
            if (aria != null && aria.Length > 4000) return false;
            string[] blocked = new string[] {
                "newpassword", "confirmpassword", "repeatpassword", "onetimecode", "verificationcode", "passcode"
            };
            string[] values = new string[] { automationId, name, help, aria };
            foreach (string value in values)
            {
                string token = FieldToken(value);
                if (token.Length == 0) continue;
                if (token == "pin" || token == "otp") return false;
                foreach (string word in blocked)
                {
                    if (token.Contains(word)) return false;
                }
            }
            return true;
        }

        public static bool AccountFieldMatch(string automationId, string name, string help)
        {
            string[] identifiers = new string[] {
                "username", "useremail", "email", "emailaddress", "login", "loginfmt",
                "loginusername", "loginemail", "identifierid", "account", "accountname"
            };
            string id = FieldToken(automationId);
            foreach (string item in identifiers)
            {
                if (id == item) return true;
            }
            string[] labels = new string[] {
                "username", "email", "emailaddress", "emailorusername", "usernameoremail",
                "accountname", "yourusername", "youremail", "youremailaddress"
            };
            string nameToken = FieldToken(name);
            string helpToken = FieldToken(help);
            foreach (string item in labels)
            {
                if (nameToken == item || helpToken == item) return true;
            }
            return false;
        }

        public static bool AuthenticodeTrusted(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            WinTrustFileInfo info = new WinTrustFileInfo(path);
            IntPtr infoPtr = IntPtr.Zero;
            try
            {
                infoPtr = Marshal.AllocCoTaskMem(Marshal.SizeOf(typeof(WinTrustFileInfo)));
                Marshal.StructureToPtr(info, infoPtr, false);
                WinTrustData data = new WinTrustData(infoPtr);
                int result = WinVerifyTrust(IntPtr.Zero, WintrustVerify, data);
                data.StateAction = 2;
                WinVerifyTrust(IntPtr.Zero, WintrustVerify, data);
                return result == 0;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (infoPtr != IntPtr.Zero)
                {
                    Marshal.DestroyStructure(infoPtr, typeof(WinTrustFileInfo));
                    Marshal.FreeCoTaskMem(infoPtr);
                }
                info.Free();
            }
        }

        static string PropString(AutomationElement element, int id)
        {
            try
            {
                object value = element.GetCurrentPropertyValue(AutomationProperty.LookupById(id));
                if (value == null || object.Equals(value, AutomationElement.NotSupported)) return null;
                string text = value as string;
                if (text == null) return null;
                text = text.Trim();
                return text.Length == 0 ? null : text;
            }
            catch { return null; }
        }

        static int PropInt(AutomationElement element, int id)
        {
            try
            {
                object value = element.GetCurrentPropertyValue(AutomationProperty.LookupById(id));
                if (value == null || object.Equals(value, AutomationElement.NotSupported)) return 0;
                return Convert.ToInt32(value, CultureInfo.InvariantCulture);
            }
            catch { return 0; }
        }

        static string DocumentOrigin(AutomationElement element)
        {
            string origin = WebOrigin(PropString(element, LegacyValuePropertyId));
            if (origin != null) return origin;
            object pattern;
            if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) && pattern != null)
            {
                try
                {
                    origin = WebOrigin(((ValuePattern)pattern).Current.Value);
                    if (origin != null) return origin;
                }
                catch { }
            }
            return WebOrigin(PropString(element, ValuePropertyId));
        }

        static bool IsPasswordEdit(AutomationElement element)
        {
            try { return element != null && element.Current.ControlType == ControlType.Edit && element.Current.IsPassword; }
            catch { return false; }
        }

        static IntPtr NativePasswordHwnd(AutomationElement element)
        {
            try
            {
                int raw = element.Current.NativeWindowHandle;
                if (raw == 0) return IntPtr.Zero;
                IntPtr hwnd = new IntPtr(raw);
                StringBuilder cls = new StringBuilder(64);
                if (Win32.GetClassName(hwnd, cls, cls.Capacity) <= 0 || cls.ToString() != "Edit") return IntPtr.Zero;
                if ((Win32.GetWindowLong(hwnd, -16) & 0x20) == 0) return IntPtr.Zero;
                return hwnd;
            }
            catch { return IntPtr.Zero; }
        }

        static bool HasPasswordText(AutomationElement element)
        {
            try
            {
                IntPtr hwnd = NativePasswordHwnd(element);
                if (hwnd != IntPtr.Zero)
                {
                    IntPtr result;
                    IntPtr sent = Win32.SendMessageTimeout(hwnd, 0x000E, IntPtr.Zero, IntPtr.Zero, 2, 200, out result);
                    if (sent != IntPtr.Zero) return result.ToInt64() > 0;
                }
                object pattern;
                if (!element.TryGetCurrentPattern(TextPattern.Pattern, out pattern) || pattern == null) return false;
                TextPattern text = (TextPattern)pattern;
                TextPatternRange range = text.DocumentRange;
                if (range == null) return false;
                if (range.CompareEndpoints(TextPatternRangeEndpoint.Start, range, TextPatternRangeEndpoint.End) != 0) return true;
                TextPatternRange[] selection = text.GetSelection();
                if (selection == null) return false;
                foreach (TextPatternRange item in selection)
                {
                    if (item == null) continue;
                    if (item.CompareEndpoints(TextPatternRangeEndpoint.Start, item, TextPatternRangeEndpoint.End) != 0) return true;
                    if (range.CompareEndpoints(TextPatternRangeEndpoint.Start, item, TextPatternRangeEndpoint.Start) != 0) return true;
                }
            }
            catch { }
            return false;
        }

        static bool CanFill(AutomationElement element)
        {
            try { if (!element.Current.IsEnabled) return false; }
            catch { return false; }
            if (NativePasswordHwnd(element) != IntPtr.Zero) return true;
            object pattern;
            if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) && pattern != null)
            {
                try { return !((ValuePattern)pattern).Current.IsReadOnly; }
                catch { return false; }
            }
            return false;
        }

        static bool SetElementText(AutomationElement element, string value)
        {
            IntPtr hwnd = NativePasswordHwnd(element);
            if (hwnd != IntPtr.Zero)
            {
                try
                {
                    IntPtr result;
                    if (Win32.SendMessageTimeoutW(hwnd, 0x000C, IntPtr.Zero, value, 2, 1000, out result) != IntPtr.Zero) return true;
                }
                catch { }
            }
            object pattern;
            if (element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) && pattern != null)
            {
                try
                {
                    ValuePattern valuePattern = (ValuePattern)pattern;
                    if (valuePattern.Current.IsReadOnly) return false;
                    valuePattern.SetValue(value);
                    return true;
                }
                catch { return false; }
            }
            return false;
        }

        static string ReadValue(AutomationElement element)
        {
            object pattern;
            if (!element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) || pattern == null) return null;
            try { return ((ValuePattern)pattern).Current.Value; }
            catch { return null; }
        }

        static PasswordContext PasswordContextOf(AutomationElement field)
        {
            if (!IsPasswordEdit(field)) return null;
            string origin = null;
            AutomationElement scope = null;
            AutomationElement form = null;
            bool sameOrigin = true;
            TreeWalker walker = TreeWalker.ControlViewWalker;
            AutomationElement node;
            try { node = walker.GetParent(field); }
            catch { return null; }
            for (int i = 0; i < 64 && node != null && node != AutomationElement.RootElement; i++)
            {
                ControlType type;
                try { type = node.Current.ControlType; }
                catch { return null; }
                if (type == ControlType.Window)
                {
                    PasswordContext context = new PasswordContext();
                    context.Window = node;
                    context.Origin = origin;
                    context.LoginScope = sameOrigin ? scope : null;
                    return context;
                }
                if (origin == null && form == null && PropInt(node, LandmarkTypePropertyId) == FormLandmarkTypeId) form = node;
                if (type == ControlType.Document)
                {
                    string verified = DocumentOrigin(node);
                    if (verified == null) return null;
                    if (origin != null) sameOrigin = sameOrigin && origin == verified;
                    else
                    {
                        origin = verified;
                        if (verified.StartsWith("https://", StringComparison.Ordinal)) scope = form ?? node;
                    }
                }
                try { node = walker.GetParent(node); }
                catch { return null; }
            }
            return null;
        }

        static void CollectChildren(AutomationElement parent, Queue<AutomationElement> nodes)
        {
            TreeWalker walker = TreeWalker.ControlViewWalker;
            AutomationElement child;
            try { child = walker.GetFirstChild(parent); }
            catch { return; }
            while (child != null)
            {
                nodes.Enqueue(child);
                try { child = walker.GetNextSibling(child); }
                catch { return; }
            }
        }

        static WebLogin WebLoginOf(AutomationElement password, PasswordContext context)
        {
            if (context == null || context.LoginScope == null || context.Origin == null) return null;
            if (!PasswordLabelAllowed(
                PropString(password, AutomationElement.AutomationIdProperty.Id),
                NameOf(password),
                PropString(password, AutomationElement.HelpTextProperty.Id),
                PropString(password, AriaPropertiesPropertyId))) return null;
            Queue<AutomationElement> nodes = new Queue<AutomationElement>();
            CollectChildren(context.LoginScope, nodes);
            List<AutomationElement> accounts = new List<AutomationElement>();
            bool found = false;
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(600);
            for (int seen = 0; seen < 240 && nodes.Count > 0; seen++)
            {
                if (DateTime.UtcNow > deadline) return null;
                AutomationElement node = nodes.Dequeue();
                ControlType type;
                try { type = node.Current.ControlType; }
                catch { return null; }
                if (type == ControlType.Document) continue;
                if (type == ControlType.Edit)
                {
                    if (IsPasswordEdit(node))
                    {
                        if (found || !Automation.Compare(node, password)) return null;
                        found = true;
                    }
                    else if (!found && AccountFieldMatch(
                        PropString(node, AutomationElement.AutomationIdProperty.Id),
                        NameOf(node),
                        PropString(node, AutomationElement.HelpTextProperty.Id)))
                    {
                        accounts.Add(node);
                    }
                }
                CollectChildren(node, nodes);
            }
            if (!found) return null;
            WebLogin login = new WebLogin();
            login.Origin = context.Origin;
            if (accounts.Count == 1)
            {
                string value = ReadValue(accounts[0]);
                if (value != null)
                {
                    login.AccountField = accounts[0];
                    login.Account = value;
                }
            }
            return login;
        }

        static bool TrustedBrowserProcess(int pid)
        {
            try
            {
                using (Process process = Process.GetProcessById(pid))
                {
                    string path = process.MainModule.FileName;
                    return TrustedBrowserPublisher(path, X509Certificate.CreateFromSignedFile(path).Subject, AuthenticodeTrusted(path));
                }
            }
            catch { return false; }
        }

        static long StartTicks(int pid)
        {
            using (Process process = Process.GetProcessById(pid))
            {
                return process.StartTime.ToUniversalTime().Ticks;
            }
        }

        static string AppDisplayName(int pid)
        {
            using (Process process = Process.GetProcessById(pid))
            {
                try
                {
                    string description = process.MainModule.FileVersionInfo.FileDescription;
                    if (!string.IsNullOrWhiteSpace(description)) return description.Trim();
                }
                catch { }
                return process.ProcessName;
            }
        }

        static PasswordBinding RemovePassword(string token)
        {
            lock (PasswordLock)
            {
                PasswordBinding binding;
                if (!PasswordFields.TryGetValue(token, out binding)) return null;
                PasswordFields.Remove(token);
                return binding;
            }
        }

        static void AddPasswordCandidates(List<AutomationElement> list, AutomationElement element, int pid)
        {
            TreeWalker walker = TreeWalker.ControlViewWalker;
            AutomationElement node = element;
            for (int i = 0; i < 3 && node != null && node != AutomationElement.RootElement; i++)
            {
                try { if (node.Current.ProcessId == pid) list.Add(node); }
                catch { return; }
                try { node = walker.GetParent(node); }
                catch { return; }
            }
        }

        static bool FrameContains(AutomationElement element, bool hasPoint, double x, double y)
        {
            if (!hasPoint) return true;
            try
            {
                System.Windows.Rect rect = element.Current.BoundingRectangle;
                if (rect.IsEmpty || rect.Width <= 0 || rect.Height <= 0) return false;
                return rect.Contains(new System.Windows.Point(x, y));
            }
            catch { return false; }
        }

        static Dictionary<string, object> BindPassword(AutomationElement field, int pid, PasswordContext context)
        {
            System.Windows.Rect rect = field.Current.BoundingRectangle;
            string token = Guid.NewGuid().ToString();
            DateTime now = DateTime.UtcNow;
            WebLogin login = TrustedBrowserProcess(pid) ? WebLoginOf(field, context) : null;
            string appName = AppDisplayName(pid);
            PasswordBinding binding = new PasswordBinding();
            binding.Element = field;
            binding.Window = context.Window;
            binding.Origin = context.Origin;
            binding.LoginOrigin = login == null ? null : login.Origin;
            binding.Pid = pid;
            binding.StartTicks = StartTicks(pid);
            binding.Expires = now.AddSeconds(305);
            lock (PasswordLock)
            {
                List<string> stale = new List<string>();
                foreach (KeyValuePair<string, PasswordBinding> entry in PasswordFields)
                {
                    if (entry.Value.Expires <= now) stale.Add(entry.Key);
                }
                foreach (string key in stale) PasswordFields.Remove(key);
                while (PasswordFields.Count >= PasswordFieldLimit)
                {
                    string oldest = null;
                    DateTime expiry = DateTime.MaxValue;
                    foreach (KeyValuePair<string, PasswordBinding> entry in PasswordFields)
                    {
                        if (entry.Value.Expires < expiry)
                        {
                            expiry = entry.Value.Expires;
                            oldest = entry.Key;
                        }
                    }
                    if (oldest == null) break;
                    PasswordFields.Remove(oldest);
                }
                PasswordFields[token] = binding;
            }
            Dictionary<string, object> destination = new Dictionary<string, object>();
            destination["app"] = appName;
            if (context.Origin != null) destination["origin"] = context.Origin;
            Dictionary<string, object> output = new Dictionary<string, object>();
            output["token"] = token;
            output["frame"] = Rect(rect.X, rect.Y, rect.Width, rect.Height);
            output["destination"] = destination;
            if (login != null)
            {
                Dictionary<string, object> metadata = new Dictionary<string, object>();
                metadata["origin"] = login.Origin;
                if (login.Account != null) metadata["account"] = login.Account;
                output["login"] = metadata;
            }
            return output;
        }

        static Dictionary<string, object> PreparePassword(Dictionary<string, object> args)
        {
            int pid = Int(args, "pid", 0);
            if (pid == Process.GetCurrentProcess().Id)
            {
                throw new WorkerException("self_target", "Refusing to read this worker's own UI for ui.prepare_password. Target the other app instead.");
            }
            try
            {
                bool hasPoint = false;
                double x = 0, y = 0;
                if (args != null && args.ContainsKey("x") && args.ContainsKey("y"))
                {
                    x = Num(args, "x", double.NaN);
                    y = Num(args, "y", double.NaN);
                    hasPoint = !double.IsNaN(x) && !double.IsInfinity(x) && !double.IsNaN(y) && !double.IsInfinity(y);
                }
                bool signInFailed = Bool(args, "sign_in_failed", false);
                List<AutomationElement> candidates = new List<AutomationElement>();
                try
                {
                    AutomationElement focused = AutomationElement.FocusedElement;
                    if (focused != null) AddPasswordCandidates(candidates, focused, pid);
                }
                catch { }
                if (hasPoint)
                {
                    AutomationElement hit = ElementAt(x, y);
                    if (hit != null) AddPasswordCandidates(candidates, hit, pid);
                }
                foreach (AutomationElement field in candidates)
                {
                    try
                    {
                        if (field.Current.ProcessId != pid) continue;
                        PasswordContext context = PasswordContextOf(field);
                        if (context == null || context.Window == null) continue;
                        System.Windows.Rect rect = field.Current.BoundingRectangle;
                        if (rect.IsEmpty || rect.Width <= 0 || rect.Height <= 0) continue;
                        if (!FrameContains(field, hasPoint, x, y)) continue;
                        if (!signInFailed && context.Origin != null && HasPasswordText(field))
                        {
                            Dictionary<string, object> present = new Dictionary<string, object>();
                            present["password_present"] = true;
                            return present;
                        }
                        if (!CanFill(field)) continue;
                        return BindPassword(field, pid, context);
                    }
                    catch { }
                }
            }
            catch (WorkerException) { throw; }
            catch { }
            return new Dictionary<string, object>();
        }

        static Dictionary<string, object> Filled(bool ok)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["filled"] = ok;
            return d;
        }

        static Dictionary<string, object> FillPassword(Dictionary<string, object> args)
        {
            try
            {
                string token = Str(args, "token");
                string password = args != null && args.ContainsKey("password") ? args["password"] as string : null;
                if (string.IsNullOrEmpty(token) || string.IsNullOrEmpty(password) || password.Length > 4096) return Filled(false);
                PasswordBinding binding = RemovePassword(token);
                if (binding == null || binding.Expires <= DateTime.UtcNow) return Filled(false);
                long ticks;
                try { ticks = StartTicks(binding.Pid); }
                catch { return Filled(false); }
                if (ticks != binding.StartTicks) return Filled(false);
                PasswordContext context = PasswordContextOf(binding.Element);
                if (context == null || context.Origin != binding.Origin || !Automation.Compare(context.Window, binding.Window)) return Filled(false);
                if (!CanFill(binding.Element)) return Filled(false);
                bool requireAccount = Bool(args, "require_account_field", false);
                if (requireAccount && HasPasswordText(binding.Element)) return Filled(false);
                string account = Str(args, "account");
                if (account != null)
                {
                    if (account.Length == 0 || account.Length > 512 || binding.LoginOrigin == null) return Filled(false);
                    WebLogin login = WebLoginOf(binding.Element, context);
                    if (login == null || login.Origin != binding.LoginOrigin) return Filled(false);
                    if (login.AccountField != null && login.Account != null)
                    {
                        if (login.Account.Length == 0)
                        {
                            if (!SetElementText(login.AccountField, account)) return Filled(false);
                            PasswordContext updated = PasswordContextOf(binding.Element);
                            if (updated == null || updated.Origin != binding.Origin || !Automation.Compare(updated.Window, binding.Window)) return Filled(false);
                            WebLogin updatedLogin = WebLoginOf(binding.Element, updated);
                            if (updatedLogin == null || updatedLogin.Origin != binding.LoginOrigin || updatedLogin.Account != account) return Filled(false);
                            if (updatedLogin.AccountField == null || !Automation.Compare(updatedLogin.AccountField, login.AccountField)) return Filled(false);
                        }
                        else if (login.Account != account) return Filled(false);
                    }
                    else if (requireAccount) return Filled(false);
                }
                return Filled(SetElementText(binding.Element, password));
            }
            catch { return Filled(false); }
        }

        static Dictionary<string, object> DiscardPassword(Dictionary<string, object> args)
        {
            string token = Str(args, "token");
            if (!string.IsNullOrEmpty(token)) RemovePassword(token);
            return new Dictionary<string, object>();
        }

        // ---------------------------------------------------------------- screen

        private static void ResolveCaptureBounds(object[] region, out int x, out int y, out int w, out int h)
        {
            if (region != null && region.Length == 4)
            {
                x = (int)Math.Round(Convert.ToDouble(region[0], CultureInfo.InvariantCulture));
                y = (int)Math.Round(Convert.ToDouble(region[1], CultureInfo.InvariantCulture));
                w = (int)Math.Round(Convert.ToDouble(region[2], CultureInfo.InvariantCulture));
                h = (int)Math.Round(Convert.ToDouble(region[3], CultureInfo.InvariantCulture));
            }
            else
            {
                x = Win32.GetSystemMetrics(76);
                y = Win32.GetSystemMetrics(77);
                w = Win32.GetSystemMetrics(78);
                h = Win32.GetSystemMetrics(79);
            }
            if (w <= 0 || h <= 0) throw new WorkerException("invalid_arguments", "Capture region must have a positive size.");
        }

        private static Bitmap CaptureBitmap(int x, int y, int w, int h)
        {
            Bitmap bitmap = new Bitmap(w, h, PixelFormat.Format32bppArgb);
            try
            {
                using (Graphics g = Graphics.FromImage(bitmap))
                {
                    g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
                }
                return bitmap;
            }
            catch
            {
                bitmap.Dispose();
                throw;
            }
        }

        private static ImageCodecInfo GetJpegCodec()
        {
            ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
            foreach (ImageCodecInfo codec in codecs)
            {
                if (string.Equals(codec.MimeType, "image/jpeg", StringComparison.OrdinalIgnoreCase)) return codec;
            }
            return null;
        }

        private static byte[] EncodeBitmapBytes(Bitmap bitmap, string format, double quality)
        {
            using (MemoryStream ms = new MemoryStream())
            {
                if (format == "jpeg")
                {
                    ImageCodecInfo codec = GetJpegCodec();
                    if (codec != null)
                    {
                        long qVal = Math.Max(10L, Math.Min(100L, (long)Math.Round(quality * 100.0)));
                        using (EncoderParameters ep = new EncoderParameters(1))
                        {
                            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, qVal);
                            bitmap.Save(ms, codec, ep);
                        }
                        return ms.ToArray();
                    }
                    bitmap.Save(ms, ImageFormat.Jpeg);
                    return ms.ToArray();
                }
                bitmap.Save(ms, ImageFormat.Png);
                return ms.ToArray();
            }
        }

        private static Dictionary<string, object> Capture(Dictionary<string, object> a)
        {
            DateTime started = DateTime.UtcNow;
            string path = Str(a, "path");
            if (string.IsNullOrEmpty(path)) throw new WorkerException("invalid_arguments", "path is required");
            object[] region = Arr(a, "region");
            int x, y, w, h;
            ResolveCaptureBounds(region, out x, out y, out w, out h);

            string fmt = Str(a, "format");
            if (string.IsNullOrEmpty(fmt))
            {
                string ext = (Path.GetExtension(path) ?? "").ToLowerInvariant();
                fmt = (ext == ".jpg" || ext == ".jpeg") ? "jpeg" : "png";
            }
            else
            {
                fmt = fmt.ToLowerInvariant() == "jpg" ? "jpeg" : fmt.ToLowerInvariant();
            }
            int maxEdge = Math.Max(0, Int(a, "max_edge", 0));
            double quality = Num(a, "quality", 0.75);

            int outW = w, outH = h;
            byte[] encoded;
            WinFrameFeedResult gateRes;
            using (Bitmap raw = CaptureBitmap(x, y, w, h))
            {
                gateRes = WinFrameGate.FeedBitmap(raw, x, y, w, h);
                int longest = Math.Max(w, h);
                if (maxEdge > 0 && longest > maxEdge)
                {
                    double scale = (double)maxEdge / longest;
                    outW = Math.Max(1, (int)Math.Round(w * scale));
                    outH = Math.Max(1, (int)Math.Round(h * scale));
                    using (Bitmap resized = new Bitmap(outW, outH, PixelFormat.Format32bppArgb))
                    {
                        using (Graphics g = Graphics.FromImage(resized))
                        {
                            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                            g.DrawImage(raw, 0, 0, outW, outH);
                        }
                        encoded = EncodeBitmapBytes(resized, fmt, quality);
                    }
                }
                else
                {
                    encoded = EncodeBitmapBytes(raw, fmt, quality);
                }
            }
            File.WriteAllBytes(path, encoded);

            Dictionary<string, object> d = new Dictionary<string, object>();
            d["path"] = path;
            d["width"] = outW;
            d["height"] = outH;
            d["source_width"] = w;
            d["source_height"] = h;
            d["rect"] = Rect(x, y, w, h);
            d["bytes"] = encoded.Length;
            d["format"] = fmt;
            d["frame_seq"] = gateRes.Seq;
            d["capture_ms"] = (int)Math.Round((DateTime.UtcNow - started).TotalMilliseconds);
            d["source"] = "gdi_memory";
            if (gateRes.Changed)
            {
                d["changed_rect"] = Rect(gateRes.X, gateRes.Y, gateRes.Width, gateRes.Height);
            }
            return d;
        }

        private static Dictionary<string, object> CaptureBase64(Dictionary<string, object> a)
        {
            DateTime started = DateTime.UtcNow;
            object[] region = Arr(a, "region");
            int x, y, w, h;
            ResolveCaptureBounds(region, out x, out y, out w, out h);

            string fmt = Str(a, "format");
            if (string.IsNullOrEmpty(fmt)) fmt = "jpeg";
            else fmt = fmt.ToLowerInvariant() == "jpg" ? "jpeg" : fmt.ToLowerInvariant();
            int maxEdge = Math.Max(0, Int(a, "max_edge", 1280));
            double quality = Num(a, "quality", 0.75);

            int outW = w, outH = h;
            byte[] encoded;
            WinFrameFeedResult gateRes;
            using (Bitmap raw = CaptureBitmap(x, y, w, h))
            {
                gateRes = WinFrameGate.FeedBitmap(raw, x, y, w, h);
                int longest = Math.Max(w, h);
                if (maxEdge > 0 && longest > maxEdge)
                {
                    double scale = (double)maxEdge / longest;
                    outW = Math.Max(1, (int)Math.Round(w * scale));
                    outH = Math.Max(1, (int)Math.Round(h * scale));
                    using (Bitmap resized = new Bitmap(outW, outH, PixelFormat.Format32bppArgb))
                    {
                        using (Graphics g = Graphics.FromImage(resized))
                        {
                            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                            g.DrawImage(raw, 0, 0, outW, outH);
                        }
                        encoded = EncodeBitmapBytes(resized, fmt, quality);
                    }
                }
                else
                {
                    encoded = EncodeBitmapBytes(raw, fmt, quality);
                }
            }

            Dictionary<string, object> d = new Dictionary<string, object>();
            d["base64"] = Convert.ToBase64String(encoded);
            d["mime_type"] = fmt == "png" ? "image/png" : "image/jpeg";
            d["width"] = outW;
            d["height"] = outH;
            d["source_width"] = w;
            d["source_height"] = h;
            d["rect"] = Rect(x, y, w, h);
            d["bytes"] = encoded.Length;
            d["format"] = fmt;
            d["frame_seq"] = gateRes.Seq;
            d["capture_ms"] = (int)Math.Round((DateTime.UtcNow - started).TotalMilliseconds);
            d["source"] = "gdi_memory";
            return d;
        }

        private static Dictionary<string, object> ScreenFrameSeq(Dictionary<string, object> a)
        {
            object[] region = Arr(a, "region");
            int x, y, w, h;
            ResolveCaptureBounds(region, out x, out y, out w, out h);
            using (Bitmap bmp = CaptureBitmap(x, y, w, h))
            {
                WinFrameFeedResult res = WinFrameGate.FeedBitmap(bmp, x, y, w, h);
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["frame_seq"] = res.Seq;
                return d;
            }
        }

        private static Dictionary<string, object> ScreenWaitChange(Dictionary<string, object> a)
        {
            DateTime started = DateTime.UtcNow;
            long afterSeq = (long)Math.Max(0, Math.Round(Num(a, "after_seq", 0)));
            int timeoutMs = Math.Max(20, Math.Min(10000, Int(a, "timeout_ms", 500)));
            int minSettleMs = Math.Max(0, Math.Min(500, Int(a, "min_settle_ms", 35)));
            object[] region = Arr(a, "region");
            bool hasRegion = region != null && region.Length == 4;
            int x, y, w, h;
            ResolveCaptureBounds(region, out x, out y, out w, out h);

            if (afterSeq <= 0)
            {
                using (Bitmap baseline = CaptureBitmap(x, y, w, h))
                {
                    afterSeq = WinFrameGate.FeedBitmap(baseline, x, y, w, h).Seq;
                }
            }

            WinFrameChangeEntry hit;
            if (WinFrameGate.HasChangeAfter(afterSeq, hasRegion, x, y, w, h, out hit))
            {
                if (minSettleMs > 0) Thread.Sleep(minSettleMs);
                Dictionary<string, object> quick = new Dictionary<string, object>();
                quick["changed"] = true;
                quick["waited_ms"] = (int)Math.Round((DateTime.UtcNow - started).TotalMilliseconds);
                quick["frame_seq"] = hit.Seq;
                quick["changed_rect"] = Rect(hit.X, hit.Y, hit.Width, hit.Height);
                return quick;
            }

            DateTime deadline = started.AddMilliseconds(timeoutMs);
            while (DateTime.UtcNow < deadline)
            {
                using (Bitmap sample = CaptureBitmap(x, y, w, h))
                {
                    WinFrameFeedResult res = WinFrameGate.FeedBitmap(sample, x, y, w, h);
                    if (res.Changed && res.Seq > afterSeq && (!hasRegion || WinFrameGate.RectsIntersect(res.X, res.Y, res.Width, res.Height, x, y, w, h)))
                    {
                        if (minSettleMs > 0) Thread.Sleep(minSettleMs);
                        Dictionary<string, object> found = new Dictionary<string, object>();
                        found["changed"] = true;
                        found["waited_ms"] = (int)Math.Round((DateTime.UtcNow - started).TotalMilliseconds);
                        found["frame_seq"] = res.Seq;
                        found["changed_rect"] = Rect(res.X, res.Y, res.Width, res.Height);
                        return found;
                    }
                }
                int remaining = (int)(deadline - DateTime.UtcNow).TotalMilliseconds;
                if (remaining <= 0) break;
                Thread.Sleep(Math.Min(35, remaining));
            }

            Dictionary<string, object> timedOut = new Dictionary<string, object>();
            timedOut["changed"] = false;
            timedOut["waited_ms"] = (int)Math.Round((DateTime.UtcNow - started).TotalMilliseconds);
            timedOut["frame_seq"] = WinFrameGate.CurrentSeq();
            return timedOut;
        }

        private static Dictionary<string, object> ScreenDiffRegion(Dictionary<string, object> a)
        {
            long sinceSeq = (long)Math.Max(0, Math.Round(Num(a, "since_seq", 0)));
            object[] region = Arr(a, "region");
            if (region == null || region.Length != 4)
            {
                Dictionary<string, object> fallback = new Dictionary<string, object>();
                fallback["changed"] = true;
                fallback["latest_seq"] = WinFrameGate.CurrentSeq();
                return fallback;
            }
            int x, y, w, h;
            ResolveCaptureBounds(region, out x, out y, out w, out h);
            if (WinFrameGate.HistoryOverflowed(sinceSeq))
            {
                Dictionary<string, object> overflow = new Dictionary<string, object>();
                overflow["changed"] = true;
                overflow["latest_seq"] = WinFrameGate.CurrentSeq();
                return overflow;
            }
            WinFrameChangeEntry hit;
            if (WinFrameGate.HasChangeAfter(sinceSeq, true, x, y, w, h, out hit))
            {
                Dictionary<string, object> cached = new Dictionary<string, object>();
                cached["changed"] = true;
                cached["latest_seq"] = WinFrameGate.CurrentSeq();
                return cached;
            }
            // Pull-based live sample of ONLY the requested region to verify no uncaptured change occurred.
            using (Bitmap sample = CaptureBitmap(x, y, w, h))
            {
                WinFrameFeedResult res = WinFrameGate.FeedBitmap(sample, x, y, w, h);
                bool changed = res.Changed && res.Seq > sinceSeq && WinFrameGate.RectsIntersect(res.X, res.Y, res.Width, res.Height, x, y, w, h);
                Dictionary<string, object> live = new Dictionary<string, object>();
                live["changed"] = changed;
                live["latest_seq"] = res.Seq;
                return live;
            }
        }

        public static Dictionary<string, object> CaptureOcrMemory(Dictionary<string, object> a, int maxDimension)
        {
            DateTime started = DateTime.UtcNow;
            object[] region = Arr(a, "region");
            int x, y, w, h;
            ResolveCaptureBounds(region, out x, out y, out w, out h);

            double factor = 1.0;
            WinFrameFeedResult gateRes;
            MemoryStream ms = new MemoryStream();
            try
            {
                using (Bitmap raw = CaptureBitmap(x, y, w, h))
                {
                    gateRes = WinFrameGate.FeedBitmap(raw, x, y, w, h);
                    int longest = Math.Max(w, h);
                    if (maxDimension > 0 && longest > maxDimension)
                    {
                        double scale = (double)maxDimension / longest;
                        int sw = Math.Max(1, (int)Math.Floor(w * scale));
                        int sh = Math.Max(1, (int)Math.Floor(h * scale));
                        factor = (double)sw / w;
                        using (Bitmap scaled = new Bitmap(sw, sh, PixelFormat.Format32bppArgb))
                        {
                            using (Graphics g = Graphics.FromImage(scaled))
                            {
                                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                                g.DrawImage(raw, 0, 0, sw, sh);
                            }
                            scaled.Save(ms, ImageFormat.Bmp);
                        }
                    }
                    else
                    {
                        raw.Save(ms, ImageFormat.Bmp);
                    }
                }
                ms.Position = 0;
            }
            catch
            {
                ms.Dispose();
                throw;
            }

            Dictionary<string, object> d = new Dictionary<string, object>();
            d["width"] = w;
            d["height"] = h;
            d["factor"] = factor;
            d["rect"] = Rect(x, y, w, h);
            d["frame_seq"] = gateRes.Seq;
            d["capture_ms"] = (int)Math.Round((DateTime.UtcNow - started).TotalMilliseconds);
            d["stream"] = ms;
            return d;
        }

        public static Dictionary<string, object> PrepareOcrImage(string path, int maxDimension)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) throw new WorkerException("not_found", "Image not found: " + path);
            Dictionary<string, object> d = new Dictionary<string, object>();
            using (Image image = Image.FromFile(path))
            {
                int w = image.Width, h = image.Height;
                d["width"] = w;
                d["height"] = h;
                int longest = Math.Max(w, h);
                if (maxDimension <= 0 || longest <= maxDimension)
                {
                    d["path"] = path;
                    d["factor"] = 1.0;
                    d["temp"] = false;
                    return d;
                }
                double factor = (double)maxDimension / longest;
                int sw = Math.Max(1, (int)Math.Floor(w * factor)), sh = Math.Max(1, (int)Math.Floor(h * factor));
                string scaled = Path.Combine(Path.GetTempPath(), "jellybot-ocr-" + Guid.NewGuid().ToString("N") + ".png");
                using (Bitmap bitmap = new Bitmap(sw, sh, PixelFormat.Format32bppArgb))
                {
                    using (Graphics g = Graphics.FromImage(bitmap))
                    {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.DrawImage(image, 0, 0, sw, sh);
                    }
                    bitmap.Save(scaled, ImageFormat.Png);
                }
                d["path"] = scaled;
                d["factor"] = (double)sw / w;
                d["temp"] = true;
                return d;
            }
        }
    }
}
'@

$references = @('System.Drawing', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase', 'System.Web.Extensions')

function Import-WorkerTypes {
    $cacheRoot = $env:JELLYBOT_COMPUTER_USE_CACHE
    if (-not $cacheRoot) { $cacheRoot = Join-Path ([IO.Path]::GetTempPath()) 'jellybot-computer-use' }
    $sha = [Security.Cryptography.SHA256]::Create()
    $seed = $source + '|' + [Environment]::Version + '|' + [IntPtr]::Size
    $hash = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($seed)) | Select-Object -First 8 | ForEach-Object { $_.ToString('x2') })
    $dll = Join-Path $cacheRoot "JellyBotComputerUse-$hash.dll"
    if (Test-Path -LiteralPath $dll) {
        try { Add-Type -Path $dll; return } catch { }
    }
    try {
        New-Item -ItemType Directory -Force -Path $cacheRoot | Out-Null
        Add-Type -TypeDefinition $source -ReferencedAssemblies $references -OutputAssembly $dll -OutputType Library
        Add-Type -Path $dll
    } catch {
        Add-Type -TypeDefinition $source -ReferencedAssemblies $references
    }
}

$script:ocrReady = $false
$script:asTaskGeneric = $null

function Initialize-Ocr {
    if ($script:ocrReady) { return }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
    $null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime]
    $null = [Windows.Storage.Streams.RandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Foundation.IAsyncOperation`1, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]
    $script:asTaskGeneric = [System.WindowsRuntimeSystemExtensions].GetMethods() |
        Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
        Select-Object -First 1
    $script:ocrReady = $true
}

function Wait-WinRt($operation, [Type]$resultType) {
    $task = $script:asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($operation))
    [void]$task.Wait(-1)
    return $task.Result
}

function Resolve-OcrEngine($arguments) {
    $engine = $null
    $used = ''
    foreach ($tag in @($arguments['languages'])) {
        if (-not $tag) { continue }
        try {
            $language = New-Object Windows.Globalization.Language ([string]$tag)
            if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($language)) {
                $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
                if ($engine) { $used = $language.LanguageTag; break }
            }
        } catch { }
    }
    if (-not $engine) {
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
        if ($engine) { $used = $engine.RecognizerLanguage.LanguageTag }
    }
    if (-not $engine) {
        throw 'No Windows OCR language is installed. Add one under Settings > Time & language > Language & region (with the Optical character recognition feature).'
    }
    return @{ engine = $engine; language = $used }
}

function Invoke-Ocr($arguments, $builder) {
    Initialize-Ocr
    $maxDimension = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    $prepared = [JellyBotComputerUse.Worker]::PrepareOcrImage([string]$arguments['path'], $maxDimension)
    try {
        $resolved = Resolve-OcrEngine $arguments
        $engine = $resolved.engine
        $used = $resolved.language
        $file = Wait-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync([string]$prepared['path'])) ([Windows.Storage.StorageFile])
        $stream = Wait-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        try {
            $decoder = Wait-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
            $bitmap = Wait-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            $result = Wait-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        } finally {
            $stream.Dispose()
        }
        $builder.Begin([double]$prepared['factor'], [int]$prepared['width'], [int]$prepared['height'], [string]$used)
        foreach ($line in $result.Lines) {
            $builder.BeginLine([string]$line.Text)
            foreach ($word in $line.Words) {
                $rect = $word.BoundingRect
                $builder.AddWord([string]$word.Text, [double]$rect.X, [double]$rect.Y, [double]$rect.Width, [double]$rect.Height)
            }
        }
        $builder.End()
    } finally {
        if ($prepared['temp']) { Remove-Item -LiteralPath ([string]$prepared['path']) -Force -ErrorAction SilentlyContinue }
    }
}

function Invoke-OcrRegion($arguments, $builder) {
    Initialize-Ocr
    $maxDimension = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    $prepared = [JellyBotComputerUse.Worker]::CaptureOcrMemory($arguments, $maxDimension)
    $memStream = $prepared['stream']
    $ras = $null
    try {
        $resolved = Resolve-OcrEngine $arguments
        $engine = $resolved.engine
        $used = $resolved.language
        $ocrWatch = [System.Diagnostics.Stopwatch]::StartNew()
        $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memStream)
        $decoder = Wait-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Wait-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result = Wait-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        $ocrWatch.Stop()
        $builder.Begin([double]$prepared['factor'], [int]$prepared['width'], [int]$prepared['height'], [string]$used)
        foreach ($line in $result.Lines) {
            $builder.BeginLine([string]$line.Text)
            foreach ($word in $line.Words) {
                $rect = $word.BoundingRect
                $builder.AddWord([string]$word.Text, [double]$rect.X, [double]$rect.Y, [double]$rect.Width, [double]$rect.Height)
            }
        }
        $builder.End()
        $builder.Result['rect'] = $prepared['rect']
        $builder.Result['frame_seq'] = $prepared['frame_seq']
        $builder.Result['capture_ms'] = $prepared['capture_ms']
        $builder.Result['ocr_ms'] = [int]$ocrWatch.ElapsedMilliseconds
        $builder.Result['source'] = 'gdi_memory'
    } finally {
        if ($null -ne $ras) { try { $ras.Dispose() } catch { } }
        if ($null -ne $memStream) { try { $memStream.Dispose() } catch { } }
    }
}

Import-WorkerTypes
[JellyBotComputerUse.Worker]::Init()
[JellyBotComputerUse.Worker]::InitTimers()
[JellyBotComputerUse.Worker]::StartPointerHook()

$utf8 = New-Object System.Text.UTF8Encoding $false
$reader = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), $utf8
$writer = New-Object System.IO.StreamWriter ([Console]::OpenStandardOutput()), $utf8
$writer.AutoFlush = $true
$writer.WriteLine([JellyBotComputerUse.Worker]::ReadyLine())

while ($true) {
    $line = $reader.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim().Length -eq 0) { continue }
    $response = [JellyBotComputerUse.Worker]::HandleLine($line)
    if ($response -eq '') {
        $id = [JellyBotComputerUse.Worker]::PendingId
        $cmdName = [JellyBotComputerUse.Worker]::PendingCmd
        try {
            $builder = New-Object JellyBotComputerUse.OcrBuilder
            if ($cmdName -eq 'screen.ocr_region') {
                Invoke-OcrRegion ([JellyBotComputerUse.Worker]::PendingArgs) $builder
            } else {
                Invoke-Ocr ([JellyBotComputerUse.Worker]::PendingArgs) $builder
            }
            $response = [JellyBotComputerUse.Worker]::Ok($id, $builder.Result)
        } catch {
            $response = [JellyBotComputerUse.Worker]::Fail($id, $_.Exception)
        }
    }
    $writer.WriteLine($response)
}
