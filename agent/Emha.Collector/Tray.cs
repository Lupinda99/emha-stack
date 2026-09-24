using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace Emha.Collector;

// Das Symbol unten rechts in der Taskleiste. Sagt, ob die Verbindung klappt; seit 2.6 dazu
// "Hilfe anfordern" und "Geräteinformationen" (Self-Service, Kap. 99). Gestartet vom Dienst in
// jeder Benutzersitzung (Tools/UserSession.cs), nicht mehr nur über eine Anmelde-Aufgabe.
//
// Warum es NICHT selbst beim Server nachfragt: der Collector läuft als geplante Aufgabe unter
// SYSTEM, und dort liegt auch das Credential — DPAPI-geschützt in einem Ordner, auf den ein
// normaler Benutzer keinen Zugriff hat. Das Tray läuft dagegen in der Sitzung des angemeldeten
// Benutzers. Ihm das Credential zugänglich zu machen, nur damit ein Symbol grün werden kann, wäre
// die Sicherheitsgrenze für eine Farbe aufzugeben. Stattdessen schreibt der SYSTEM-Lauf eine
// winzige Statusdatei ohne jedes Geheimnis, und das Tray liest nur die.
//
// Warum direkt über die Windows-API und nicht über WinForms: ein self-contained Programm mit
// WinForms schleppt das komplette Windows-Desktop-Laufzeitpaket mit — und darin steckt auch WPF,
// das hier nie angefasst wird. Das waren gemessene 47 MB unkomprimiert für vier winzige Symbole
// und einen Tooltip. Der Code hier ist länger, das Ergebnis aber rund halb so groß und braucht
// ein Vielfaches weniger Arbeitsspeicher — bei 3000 Geräten und einem Terminalserver mit dreißig
// gleichzeitigen Sitzungen ist das kein Schönheitsargument mehr.
[SupportedOSPlatform("windows")]
internal static class Tray
{
    private const int PollSeconds = 30;
    private static readonly TimeSpan Stale = TimeSpan.FromMinutes(20);

    private enum State { Ok, Late, Failed, Unknown }

    // --- Windows-API ---------------------------------------------------------------------------

    private const int WM_DESTROY = 0x0002;
    private const int WM_COMMAND = 0x0111;
    private const int WM_TIMER = 0x0113;
    private const int WM_APP_TRAY = 0x0400 + 1;
    private const int WM_RBUTTONUP = 0x0205;
    private const int WM_CONTEXTMENU = 0x007B;

    private const int NIM_ADD = 0, NIM_MODIFY = 1, NIM_DELETE = 2;
    private const int NIF_MESSAGE = 0x01, NIF_ICON = 0x02, NIF_TIP = 0x04;
    private const int MF_STRING = 0x0000, MF_SEPARATOR = 0x0800;
    private const int TPM_RIGHTBUTTON = 0x0002, TPM_RETURNCMD = 0x0100;
    private const int IMAGE_ICON = 1, LR_DEFAULTSIZE = 0x0040;
    private const int ID_LOG = 100, ID_EXIT = 101, ID_HELP = 102, ID_INFO = 103;
    private const int MB_OK = 0x0, MB_YESNO = 0x4, MB_ICONINFORMATION = 0x40, MB_ICONQUESTION = 0x20, IDYES = 6;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NOTIFYICONDATA
    {
        public int cbSize;
        public IntPtr hWnd;
        public int uID;
        public int uFlags;
        public int uCallbackMessage;
        public IntPtr hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int x, y; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WNDCLASS
    {
        public int style;
        public IntPtr lpfnWndProc;
        public int cbClsExtra, cbWndExtra;
        public IntPtr hInstance, hIcon, hCursor, hbrBackground;
        public string lpszMenuName, lpszClassName;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public int message;
        public IntPtr wParam, lParam;
        public int time;
        public POINT pt;
    }

    private delegate IntPtr WndProcDelegate(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern ushort RegisterClassW(ref WNDCLASS c);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr CreateWindowExW(
        int exStyle, string cls, string name, int style, int x, int y, int w, int h,
        IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
    [DllImport("user32.dll")] private static extern IntPtr DefWindowProcW(IntPtr h, int m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern int GetMessageW(out MSG msg, IntPtr h, int min, int max);
    [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll")] private static extern IntPtr DispatchMessageW(ref MSG msg);
    [DllImport("user32.dll")] private static extern void PostQuitMessage(int code);
    [DllImport("user32.dll")] private static extern IntPtr SetTimer(IntPtr h, IntPtr id, int ms, IntPtr proc);
    [DllImport("user32.dll")] private static extern IntPtr CreatePopupMenu();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool AppendMenuW(IntPtr m, int flags, int id, string? item);
    [DllImport("user32.dll")] private static extern bool DestroyMenu(IntPtr m);
    [DllImport("user32.dll")] private static extern int TrackPopupMenu(IntPtr m, int flags, int x, int y, int r, IntPtr h, IntPtr rect);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr LoadImageW(
        IntPtr inst, string name, int type, int cx, int cy, int load);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr h);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern bool Shell_NotifyIconW(int msg, ref NOTIFYICONDATA data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandleW(string? name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int MessageBoxW(IntPtr h, string text, string caption, int type);

    // --- Ablauf --------------------------------------------------------------------------------

    private static NOTIFYICONDATA _nid;
    private static IntPtr _hwnd;
    private static State _state = State.Unknown;
    private static readonly Dictionary<State, IntPtr> _icons = new();
    private static WndProcDelegate? _wndProc;   // muss am Leben bleiben, sonst wird der Zeiger ungültig

    public static int Run()
    {
        // Nur einmal pro Sitzung. Ohne das sammeln sich bei jeder Anmeldung weitere Symbole an.
        using var mutex = new Mutex(true, @"Local\EmhaCollectorTray", out var isFirst);
        if (!isFirst) return 0;

        _wndProc = WndProc;
        var cls = new WNDCLASS
        {
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_wndProc),
            hInstance = GetModuleHandleW(null),
            lpszClassName = "EmhaCollectorTray",
        };
        if (RegisterClassW(ref cls) == 0)
        {
            Config.Log("Tray: Fensterklasse konnte nicht registriert werden");
            return 1;
        }

        // HWND_MESSAGE (-3): ein reines Nachrichtenfenster, das nie sichtbar wird und in keiner
        // Taskleiste auftaucht. Shell_NotifyIcon braucht trotzdem ein Fenster, an das es die
        // Mausereignisse schicken kann.
        _hwnd = CreateWindowExW(0, "EmhaCollectorTray", $"{Brand.Name} Collector", 0, 0, 0, 0, 0,
            new IntPtr(-3), IntPtr.Zero, cls.hInstance, IntPtr.Zero);
        if (_hwnd == IntPtr.Zero)
        {
            Config.Log("Tray: Fenster konnte nicht erzeugt werden");
            return 1;
        }

        _nid = new NOTIFYICONDATA
        {
            cbSize = Marshal.SizeOf<NOTIFYICONDATA>(),
            hWnd = _hwnd,
            uID = 1,
            uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP,
            uCallbackMessage = WM_APP_TRAY,
            hIcon = IconFor(State.Unknown),
            szTip = $"{Brand.Name} Collector",
        };
        Shell_NotifyIconW(NIM_ADD, ref _nid);

        Refresh();
        SetTimer(_hwnd, new IntPtr(1), PollSeconds * 1000, IntPtr.Zero);

        while (GetMessageW(out var msg, IntPtr.Zero, 0, 0) > 0)
        {
            TranslateMessage(ref msg);
            DispatchMessageW(ref msg);
        }

        Shell_NotifyIconW(NIM_DELETE, ref _nid);
        foreach (var h in _icons.Values) DestroyIcon(h);
        return 0;
    }

    private static IntPtr WndProc(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam)
    {
        switch (msg)
        {
            case WM_TIMER:
                Refresh();
                return IntPtr.Zero;

            case WM_APP_TRAY:
                // lParam trägt das eigentliche Mausereignis.
                var ev = (int)(lParam.ToInt64() & 0xFFFF);
                if (ev == WM_RBUTTONUP || ev == WM_CONTEXTMENU) ShowMenu();
                return IntPtr.Zero;

            case WM_COMMAND:
                var id = (int)(wParam.ToInt64() & 0xFFFF);
                if (id == ID_LOG) OpenLog();
                if (id == ID_HELP) RequestHelp();
                if (id == ID_INFO) ShowInfo();
                if (id == ID_EXIT) { DestroyWindow(hWnd); }
                return IntPtr.Zero;

            case WM_DESTROY:
                PostQuitMessage(0);
                return IntPtr.Zero;
        }
        return DefWindowProcW(hWnd, msg, wParam, lParam);
    }

    private static void ShowMenu()
    {
        var menu = CreatePopupMenu();
        AppendMenuW(menu, MF_STRING, 0, StatusText());
        AppendMenuW(menu, MF_SEPARATOR, 0, null);
        AppendMenuW(menu, MF_STRING, ID_HELP, "Hilfe anfordern …");
        AppendMenuW(menu, MF_STRING, ID_INFO, "Geräteinformationen");
        AppendMenuW(menu, MF_STRING, ID_LOG, "Protokoll öffnen");
        AppendMenuW(menu, MF_STRING, ID_EXIT, "Symbol ausblenden");

        GetCursorPos(out var p);
        // Ohne das bleibt das Menü stehen, wenn man daneben klickt — ein bekanntes Verhalten der
        // Shell, das genau so behandelt werden will.
        SetForegroundWindow(_hwnd);
        var cmd = TrackPopupMenu(menu, TPM_RIGHTBUTTON | TPM_RETURNCMD, p.x, p.y, 0, _hwnd, IntPtr.Zero);
        DestroyMenu(menu);

        if (cmd == ID_LOG) OpenLog();
        if (cmd == ID_HELP) RequestHelp();
        if (cmd == ID_INFO) ShowInfo();
        if (cmd == ID_EXIT) DestroyWindow(_hwnd);
    }

    // Self-Service (seit 2.6): Rückruf anfordern. Das Tray hat kein Credential — es bittet den
    // Dienst über die Named Pipe (Tools/HelpPipe.cs), der meldet es dem Server.
    private static void RequestHelp()
    {
        var q = MessageBoxW(_hwnd, "Möchten Sie Ihre IT um Hilfe bitten?\n\nWir erhalten eine Meldung mit Ihrem Namen und diesem Gerät und melden uns bei Ihnen.",
            "Hilfe anfordern", MB_YESNO | MB_ICONQUESTION);
        if (q != IDYES) return;
        var answer = Tools.HelpPipe.Request("help");
        MessageBoxW(_hwnd, answer, "Hilfe anfordern", MB_OK | MB_ICONINFORMATION);
    }

    // Was man am Telefon gefragt wird: Gerätename, Adresse, Benutzer.
    private static void ShowInfo()
    {
        var ips = new List<string>();
        try
        {
            foreach (var nic in System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces())
            {
                if (nic.OperationalStatus != System.Net.NetworkInformation.OperationalStatus.Up || nic.NetworkInterfaceType == System.Net.NetworkInformation.NetworkInterfaceType.Loopback) continue;
                foreach (var u in nic.GetIPProperties().UnicastAddresses)
                    if (u.Address.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork) ips.Add(u.Address.ToString());
            }
        }
        catch { }
        var text = $"Gerätename: {Environment.MachineName}\nBenutzer: {Environment.UserDomainName}\\{Environment.UserName}\n" +
                   $"IP-Adresse: {(ips.Count > 0 ? string.Join(", ", ips) : "–")}\nAgent: {Program.Version}\n\n{StatusText()}";
        MessageBoxW(_hwnd, text, "Geräteinformationen", MB_OK | MB_ICONINFORMATION);
    }

    private static string _statusText = "Wird geprüft …";
    private static string StatusText() => _statusText;

    private static void Refresh()
    {
        var (state, text) = ReadState();
        _statusText = text;

        if (state != _state)
        {
            _state = state;
            _nid.hIcon = IconFor(state);
        }
        // Die Sprechblase fasst 127 Zeichen; alles darüber wird stillschweigend abgeschnitten.
        _nid.szTip = text.Length <= 120 ? text : text[..119] + "…";
        Shell_NotifyIconW(NIM_MODIFY, ref _nid);
    }

    private static (State, string) ReadState()
    {
        var status = Config.ReadStatus();
        if (status is null) return (State.Unknown, "Noch kein Lauf — Collector eingerichtet?");
        if (!status.Ok) return (State.Failed, $"Keine Verbindung: {Shorten(status.Message)}");

        var age = DateTime.UtcNow - status.At;
        var when = age < TimeSpan.FromMinutes(1) ? "gerade eben" : $"vor {(int)age.TotalMinutes} Min.";
        return age > Stale
            ? (State.Late, $"Letzte Meldung {when} — länger als erwartet")
            : (State.Ok, $"Verbunden, zuletzt {when}");
    }

    private static string Shorten(string s) => s.Length <= 60 ? s : s[..59] + "…";

    // Die vier Symbole liegen fertig im Programm (erzeugt von Installer/make-icon.py) und werden
    // beim ersten Bedarf in eine Datei im Benutzertemp gelegt, weil LoadImage einen Dateipfad
    // braucht. Alternativen wären das Zerlegen des ICO-Formats von Hand oder eine
    // Zeichenbibliothek — beides teurer als eine 1,8 KB große Datei.
    private static IntPtr IconFor(State state)
    {
        if (_icons.TryGetValue(state, out var cached)) return cached;

        var name = state switch
        {
            State.Ok => "tray-ok.ico",
            State.Late => "tray-late.ico",
            State.Failed => "tray-failed.ico",
            _ => "tray-unknown.ico",
        };

        try
        {
            var dir = Path.Combine(Path.GetTempPath(), "EmhaCollector");
            Directory.CreateDirectory(dir);
            var file = Path.Combine(dir, name);
            if (!File.Exists(file))
            {
                using var res = Assembly.GetExecutingAssembly()
                    .GetManifestResourceStream("Emha.Collector." + name);
                if (res is null) return IntPtr.Zero;
                using var fs = File.Create(file);
                res.CopyTo(fs);
            }

            var handle = LoadImageW(IntPtr.Zero, file, IMAGE_ICON, 0, 0, LR_DEFAULTSIZE | 0x0010);
            _icons[state] = handle;
            return handle;
        }
        catch (Exception ex)
        {
            Config.Log($"Tray: Symbol {name} nicht ladbar — {ex.Message}");
            return IntPtr.Zero;
        }
    }

    private static void OpenLog()
    {
        try
        {
            if (File.Exists(Config.LogFile))
                System.Diagnostics.Process.Start(
                    new System.Diagnostics.ProcessStartInfo(Config.LogFile) { UseShellExecute = true });
        }
        catch
        {
            // Kein Editor verknüpft oder keine Leserechte — dann passiert eben nichts.
        }
    }
}

// Was zwischen dem SYSTEM-Lauf und dem Tray ausgetauscht wird. Bewusst genau drei Felder und
// nichts, was geheim wäre: die Datei ist für jeden lesbar.
internal sealed class CollectorStatus
{
    public bool Ok { get; set; }
    public DateTime At { get; set; }
    public string Message { get; set; } = "";
}
