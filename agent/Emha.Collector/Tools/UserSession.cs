using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace Emha.Collector.Tools;

// Der Weg vom SYSTEM-Dienst zum angemeldeten Benutzer (seit 2.6, Masterplan Kap. 99):
//   - Nachrichten und Rückfragen über WTSSendMessage: ein Meldungsfenster in jeder aktiven Sitzung,
//     auf Wunsch mit Ja/Nein und Zeitgrenze. Geht ohne Tray und ohne Hilfsprogramm, auch auf
//     Terminalservern.
//   - Das Tray-Symbol in jeder aktiven Sitzung starten (WTSQueryUserToken + CreateProcessAsUser).
//     Bisher kam es über eine Anmelde-Aufgabe, die auf manchen Systemen nicht angelegt werden
//     konnte; jetzt sorgt der Dienst selbst dafür, und zwar im Kontext des Benutzers — nie als SYSTEM.
[SupportedOSPlatform("windows")]
internal static class UserSession
{
    public enum Answer { Yes, No, Timeout, Nobody, Failed }

    private const int WTS_CURRENT_SERVER_HANDLE = 0;
    private const int MB_OK = 0x0, MB_YESNO = 0x4, MB_ICONINFORMATION = 0x40, MB_ICONWARNING = 0x30, MB_ICONQUESTION = 0x20;
    private const int MB_TOPMOST = 0x40000, MB_SETFOREGROUND = 0x10000, MB_SYSTEMMODAL = 0x1000;
    private const int IDYES = 6, IDNO = 7, IDTIMEOUT = 32000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WTS_SESSION_INFO
    {
        public int SessionId;
        public IntPtr pWinStationName;
        public int State;
    }

    [DllImport("wtsapi32.dll", SetLastError = true)]
    private static extern bool WTSEnumerateSessionsW(IntPtr server, int reserved, int version, out IntPtr info, out int count);
    [DllImport("wtsapi32.dll")] private static extern void WTSFreeMemory(IntPtr p);
    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool WTSSendMessageW(IntPtr server, int sessionId, string title, int titleLength, string message, int messageLength,
        int style, int timeout, out int response, bool wait);
    [DllImport("wtsapi32.dll", SetLastError = true)] private static extern bool WTSQueryUserToken(int sessionId, out IntPtr token);
    [DllImport("wtsapi32.dll", SetLastError = true)]
    private static extern bool WTSQuerySessionInformationW(IntPtr server, int sessionId, int infoClass, out IntPtr buffer, out int bytes);

    // Aktive Sitzungen (WTSActive = 0) mit angemeldetem Benutzer.
    public static List<(int Id, string User)> ActiveSessions() => Sessions(active: true);

    // Getrennte Sitzungen (WTSDisconnected = 4) mit Benutzer — auf Terminalservern häufig: da ist
    // jemand angemeldet, sieht aber gerade keine Rückfrage. Offene Arbeit gibt es trotzdem.
    public static List<(int Id, string User)> DisconnectedSessions() => Sessions(active: false);

    public static string SessionUser(int sessionId) => QueryString(sessionId, 5 /* WTSUserName */);

    private static List<(int Id, string User)> Sessions(bool active)
    {
        var list = new List<(int, string)>();
        if (!WTSEnumerateSessionsW(IntPtr.Zero, 0, 1, out var info, out var count)) return list;
        try
        {
            var size = Marshal.SizeOf<WTS_SESSION_INFO>();
            for (var i = 0; i < count; i++)
            {
                var s = Marshal.PtrToStructure<WTS_SESSION_INFO>(info + i * size);
                if (s.State != (active ? 0 : 4) || s.SessionId == 0) continue;
                var user = QueryString(s.SessionId, 5 /* WTSUserName */);
                if (user.Length > 0) list.Add((s.SessionId, user));
            }
        }
        finally { WTSFreeMemory(info); }
        return list;
    }

    private static string QueryString(int session, int cls)
    {
        if (!WTSQuerySessionInformationW(IntPtr.Zero, session, cls, out var buf, out _)) return "";
        try { return Marshal.PtrToStringUni(buf) ?? ""; } finally { WTSFreeMemory(buf); }
    }

    // Nachricht an alle aktiven Sitzungen, ohne auf eine Antwort zu warten.
    public static int Notify(string title, string text, bool warning = false)
    {
        var n = 0;
        foreach (var (id, _) in ActiveSessions())
        {
            var style = MB_OK | (warning ? MB_ICONWARNING : MB_ICONINFORMATION) | MB_TOPMOST | MB_SETFOREGROUND;
            if (WTSSendMessageW(IntPtr.Zero, id, title, title.Length * 2, text, text.Length * 2, style, 0, out _, false)) n++;
        }
        return n;
    }

    // Ja/Nein-Rückfrage an alle aktiven Sitzungen gleichzeitig; die erste Antwort zählt. Ohne
    // angemeldeten Benutzer: Nobody. Ohne Antwort bis zur Zeitgrenze: Timeout.
    public static (Answer Answer, string User) Ask(string title, string text, int timeoutSeconds)
    {
        var sessions = ActiveSessions();
        // Niemand vor dem Bildschirm, aber getrennte Sitzungen mit offener Arbeit (Review 2026-09-24):
        // das ist kein "niemand angemeldet" — gilt als keine Antwort, die Frist regelt den Rest.
        if (sessions.Count == 0) return DisconnectedSessions().Count > 0 ? (Answer.Timeout, "") : (Answer.Nobody, "");
        var tasks = sessions.Select(s => Task.Run(() =>
        {
            var style = MB_YESNO | MB_ICONQUESTION | MB_TOPMOST | MB_SETFOREGROUND | MB_SYSTEMMODAL;
            var ok = WTSSendMessageW(IntPtr.Zero, s.Id, title, title.Length * 2, text, text.Length * 2, style, timeoutSeconds, out var resp, true);
            var a = !ok ? Answer.Failed : resp switch { IDYES => Answer.Yes, IDNO => Answer.No, IDTIMEOUT => Answer.Timeout, _ => Answer.Timeout };
            return (a, s.User);
        })).ToList();
        // Die erste echte Antwort (Ja/Nein) gewinnt; sonst Zeitablauf.
        while (tasks.Count > 0)
        {
            var done = Task.WhenAny(tasks).GetAwaiter().GetResult();
            tasks.Remove(done);
            var r = done.Result;
            if (r.a is Answer.Yes or Answer.No) return r;
        }
        return (Answer.Timeout, "");
    }

    // --- Dokumente der angemeldeten Benutzer (seit 2.8, Köderdateien) ---------------------------
    //
    // Über das Benutzer-Token statt C:\Users\<Name>\Documents: eine Umleitung (Ordnerumleitung per
    // GPO, OneDrive-Sicherung) liefert so den Ordner, den der Benutzer wirklich benutzt. Ob er sich
    // für Köder eignet (lokal, nicht synchronisiert), entscheidet der Aufrufer.
    [DllImport("shell32.dll")]
    private static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid rfid, uint flags, IntPtr token, out IntPtr path);

    private static readonly Guid FolderDocuments = new("FDD39AD0-238F-46AF-ADB4-6C85480369C7");

    public static List<(string User, string Documents)> DocumentFolders()
    {
        var list = new List<(string, string)>();
        foreach (var (id, user) in ActiveSessions().Concat(DisconnectedSessions()))
        {
            if (!WTSQueryUserToken(id, out var token)) continue;
            try
            {
                // Den Puffer gibt der Aufrufer frei — auch wenn der Aufruf scheitert (Win32-Doku).
                var hr = SHGetKnownFolderPath(FolderDocuments, 0, token, out var p);
                try
                {
                    var path = hr == 0 ? Marshal.PtrToStringUni(p) : null;
                    if (!string.IsNullOrWhiteSpace(path)) list.Add((user, path));
                }
                finally
                {
                    if (p != IntPtr.Zero) Marshal.FreeCoTaskMem(p);
                }
            }
            finally
            {
                CloseHandle(token);
            }
        }
        return list;
    }

    // --- Tray in jeder Sitzung ------------------------------------------------------------------

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string? lpReserved, lpDesktop, lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessAsUserW(IntPtr token, string? app, string cmd, IntPtr pa, IntPtr ta, bool inherit,
        int flags, IntPtr env, string? dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("userenv.dll", SetLastError = true)] private static extern bool CreateEnvironmentBlock(out IntPtr env, IntPtr token, bool inherit);
    [DllImport("userenv.dll")] private static extern bool DestroyEnvironmentBlock(IntPtr env);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr h);

    private const int CREATE_UNICODE_ENVIRONMENT = 0x400, CREATE_NO_WINDOW = 0x08000000;

    // Sitzungen, in denen wir das Tray schon gestartet haben. Beendet der Benutzer es ("Symbol
    // ausblenden"), bleibt es bis zur nächsten Anmeldung aus — sonst käme es jede Minute zurück.
    private static readonly HashSet<int> Started = new();

    // Startet das Tray dort, wo es fehlt. Gibt die Zahl der gestarteten Instanzen zurück.
    public static int EnsureTray()
    {
        var exe = Environment.ProcessPath ?? "";
        if (exe.Length == 0) return 0;
        var running = new HashSet<int>();
        foreach (var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(exe)))
        {
            try { if (p.SessionId != 0) running.Add(p.SessionId); } catch { } finally { p.Dispose(); }
        }
        var started = 0;
        var active = ActiveSessions();
        var alive = active.Select(s => s.Id).Concat(DisconnectedSessions().Select(s => s.Id)).ToHashSet();
        Started.RemoveWhere(id => !alive.Contains(id));   // abgemeldet → beim nächsten Mal wieder starten
        foreach (var (id, _) in active)
        {
            if (running.Contains(id)) { Started.Add(id); continue; }
            if (Started.Contains(id)) continue;
            if (!WTSQueryUserToken(id, out var token)) continue;
            IntPtr env = IntPtr.Zero;
            try
            {
                CreateEnvironmentBlock(out env, token, false);
                var si = new STARTUPINFO { cb = Marshal.SizeOf<STARTUPINFO>(), lpDesktop = @"winsta0\default" };
                if (CreateProcessAsUserW(token, exe, $"\"{exe}\" --tray", IntPtr.Zero, IntPtr.Zero, false,
                        CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, env, Path.GetDirectoryName(exe), ref si, out var pi))
                {
                    CloseHandle(pi.hThread);
                    CloseHandle(pi.hProcess);
                    Started.Add(id);
                    started++;
                }
            }
            finally
            {
                if (env != IntPtr.Zero) DestroyEnvironmentBlock(env);
                CloseHandle(token);
            }
        }
        return started;
    }
}
