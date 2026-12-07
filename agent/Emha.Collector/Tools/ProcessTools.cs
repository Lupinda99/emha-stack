using System.Diagnostics;
using System.Management;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;

namespace Emha.Collector.Tools;

// Prozesse (Masterplan Kap. 83): anzeigen und beenden.
//
// Woher welche Spalte kommt, und warum:
//   Benutzer + CPU-Zeiten  WTSEnumerateProcessesEx — liefert für ALLE Prozesse die Benutzer-SID
//                          und die verbrauchte Zeit, ohne jeden Prozess einzeln öffnen zu müssen.
//                          Der naheliegende Weg (Win32_Process.GetOwner je Prozess) kostet auf
//                          einem Terminalserver mit 400 Prozessen zehn Sekunden.
//   Pfad, Befehlszeile,    Win32_Process in EINER Abfrage. WorkingSetSize dort ist 64 Bit; die
//   Startzeit, RAM         Zahl aus WTS nur 32 Bit und liefe bei Prozessen über 4 GB über.
// CPU-% ist die Differenz zweier WTS-Aufnahmen im Abstand von einer halben Sekunde.
//
// Datenschutz (Kap. 83, "Für command line und path Bewertung durchführen"): Befehlszeilen können
// Kennwörter enthalten. Der Server redigiert jedes Ergebnis (command-state.js redactData) bevor es
// gespeichert wird, und die Liste wird nach einem Tag geleert (retention.js). Zusätzlich kürzt der
// Agent die Befehlszeile auf 1000 Zeichen.
[SupportedOSPlatform("windows")]
internal static class ProcessTools
{
    // Prozesse, deren Beenden Windows sofort abstürzen lässt (Bluescreen) oder die Anmeldung
    // zerstört. Das hilft niemandem, auch nicht dem Techniker, der sich verklickt hat.
    private static readonly HashSet<string> Critical = new(StringComparer.OrdinalIgnoreCase)
    {
        "system", "smss.exe", "csrss.exe", "wininit.exe", "winlogon.exe", "services.exe", "lsass.exe",
        "lsaiso.exe", "fontdrvhost.exe", "registry", "memory compression", "secure system",
    };

    public static CommandRunner.Outcome List()
    {
        var first = Snapshot();
        var sw = Stopwatch.StartNew();
        var wmi = new Dictionary<int, ManagementObject>();
        try
        {
            foreach (var p in Wmi.Query("SELECT ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine, CreationDate, WorkingSetSize FROM Win32_Process"))
            {
                var id = (int)(Wmi.Num(p, "ProcessId") ?? -1);
                if (id >= 0) wmi[id] = p; else p.Dispose();
            }
            // Mindestens eine halbe Sekunde zwischen den beiden Aufnahmen, sonst ist die CPU-Zahl
            // nur Rauschen. Die WMI-Abfrage oben zählt als Teil der Wartezeit.
            var rest = 500 - (int)sw.ElapsedMilliseconds;
            if (rest > 0) Thread.Sleep(rest);
            var second = Snapshot();
            var elapsed100ns = sw.Elapsed.Ticks; // Ticks sind 100 ns
            var cores = Math.Max(1, Environment.ProcessorCount);

            var sidNames = new Dictionary<string, string>();
            var items = new List<Dictionary<string, object?>>();
            foreach (var (pid, now) in second)
            {
                double? cpu = null;
                if (first.TryGetValue(pid, out var before) && elapsed100ns > 0)
                {
                    var delta = (now.Cpu - before.Cpu);
                    cpu = Math.Round(Math.Max(0, delta) * 100.0 / (elapsed100ns * cores), 1);
                }
                wmi.TryGetValue(pid, out var w);
                var cmd = w is null ? "" : Wmi.Str(w, "CommandLine");
                items.Add(new()
                {
                    ["pid"] = pid,
                    ["parentPid"] = w is null ? null : Wmi.Num(w, "ParentProcessId"),
                    ["name"] = now.Name.Length > 0 ? now.Name : (w is null ? "" : Wmi.Str(w, "Name")),
                    ["user"] = UserName(now.Sid, sidNames),
                    ["session"] = now.Session,
                    ["cpu"] = cpu,
                    ["memMb"] = w is not null && Wmi.Num(w, "WorkingSetSize") is long ws ? Math.Round(ws / 1048576.0, 1) : null,
                    ["threads"] = now.Threads,
                    ["handles"] = now.Handles,
                    ["started"] = w is null ? "" : CimDate(Wmi.Str(w, "CreationDate")),
                    ["path"] = w is null ? "" : Wmi.Str(w, "ExecutablePath"),
                    ["commandLine"] = cmd.Length > 1000 ? cmd[..1000] + "…" : cmd,
                    ["critical"] = Critical.Contains(now.Name) || pid <= 4,
                });
            }
            items.Sort((a, b) => Comparer<double>.Default.Compare((double?)b["cpu"] ?? 0, (double?)a["cpu"] ?? 0));
            return new CommandRunner.Outcome(true, 0, $"{items.Count} Prozesse", new { processes = items, cores });
        }
        finally
        {
            foreach (var w in wmi.Values) w.Dispose();
        }
    }

    public static CommandRunner.Outcome Kill(int pid, bool tree)
    {
        if (pid <= 4) return new(false, 2, "Systemprozesse werden nicht beendet");
        if (pid == Environment.ProcessId) return new(false, 2, "Der Agent beendet sich nicht selbst");
        Process p;
        try { p = Process.GetProcessById(pid); }
        catch (ArgumentException) { return new(true, 0, $"Prozess {pid} läuft nicht mehr"); }
        using (p)
        {
            var name = SafeName(p);
            if (Critical.Contains(name) || Critical.Contains(name + ".exe"))
                return new(false, 2, $"{name} ist ein kritischer Systemprozess und wird nicht beendet");
            p.Kill(entireProcessTree: tree);
            p.WaitForExit(10000);
            return new(true, 0, $"{name} ({pid}) beendet{(tree ? " samt untergeordneten Prozessen" : "")}");
        }
    }

    // Seit 2.9 (PROCESS_START, Abgleich Nr. 28): ein Programm starten — als SYSTEM ohne Fenster oder
    // sichtbar in der aktiven Benutzersitzung. Nur .exe unter Programme/Windows (Core/ToolRules.cs).
    // Wartet nicht auf das Ende: das Programm läuft weiter, das Ergebnis nennt die PID. Es kommt
    // bewusst NICHT in das Job-Objekt des Befehls — sonst beendete ein späterer Abbruch ein Programm,
    // das der Techniker absichtlich gestartet hat.
    public static CommandRunner.Outcome Start(string rawPath, string args, bool asUser)
    {
        // Einmal trimmen und überall denselben Wert benutzen (Review Nr. 12).
        var path = (rawPath ?? "").Trim();
        var why = Core.ToolRules.ExeAllowed(path, AllowedRoots());
        if (why.Length > 0) return new(false, 2, why);
        if (!File.Exists(path)) return new(false, 2, "Programm nicht gefunden");
        if (args.Any(c => c < 0x20)) return new(false, 2, "Argumente enthalten Steuerzeichen");
        // Die Datei bleibt bis zum Start offen, ohne Schreib-/Löschfreigabe: zwischen Prüfung und Start
        // kann sie niemand austauschen (Review Nr. 2, TOCTOU).
        var writable = CheckTrusted(path, out var hold);
        using (hold)
        {
            if (writable.Length > 0) return new(false, 2, writable);
            var workDir = Path.GetDirectoryName(path) ?? Environment.SystemDirectory;
            if (asUser)
            {
                var session = UserRun.ActiveSession(out var ambiguous);
                if (session is null) return new(false, 2, ambiguous ?? "Kein angemeldeter Benutzer — nicht gestartet");
                var pid = UserRun.Start(session, path, args, workDir);
                return new(true, 0, $"{Path.GetFileName(path)} gestartet als {session.User} (Sitzung {session.Id}, PID {pid})",
                    new { pid, user = session.User, session = session.Id });
            }
            var psi = new ProcessStartInfo(path) { Arguments = args, UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = workDir };
            using var p = Process.Start(psi);
            if (p is null) return new(false, 1, "Programm konnte nicht gestartet werden");
            return new(true, 0, $"{Path.GetFileName(path)} gestartet als SYSTEM (PID {p.Id})", new { pid = p.Id, user = "SYSTEM" });
        }
    }

    // Auch unter Programme/Windows gibt es Ordner, in die andere schreiben dürfen (Windows\Temp,
    // System32\Tasks, Programme mit „Domänen-Benutzer: Ändern", Ordner im Besitz eines Benutzers). Ein
    // Programm, das jemand außer SYSTEM/Administratoren/TrustedInstaller austauschen kann, startet der Agent
    // nicht als SYSTEM (Positivliste, Core/ToolRules.UntrustedWriter — Review Nr. 2). Geprüft werden Datei
    // und alle Ordner darüber; keiner davon darf ein Reparse-Point sein, und der aufgelöste Pfad muss der
    // geprüfte sein. "" = in Ordnung, sonst der Grund.
    internal static string WritableByNonAdmins(string path)
    {
        var why = CheckTrusted(path, out var hold);
        hold?.Dispose();
        return why;
    }

    // Wie WritableByNonAdmins; bei "" bleibt hold offen (FileShare.Read: weder schreiben noch löschen).
    internal static string CheckTrusted(string path, out FileStream? hold)
    {
        hold = null;
        static string Untrusted(System.Security.AccessControl.FileSystemSecurity sec)
        {
            var aces = new List<Core.ToolRules.Ace>();
            foreach (System.Security.AccessControl.FileSystemAccessRule rule in sec.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                aces.Add(new(rule.IdentityReference.Value, (long)rule.FileSystemRights,
                    rule.AccessControlType == System.Security.AccessControl.AccessControlType.Allow,
                    rule.PropagationFlags.HasFlag(System.Security.AccessControl.PropagationFlags.InheritOnly)));
            return Core.ToolRules.UntrustedWriter(aces, sec.GetOwner(typeof(SecurityIdentifier))?.Value);
        }
        try
        {
            var full = Path.GetFullPath(path);
            var file = new FileInfo(full);
            if (file.Attributes.HasFlag(FileAttributes.ReparsePoint)) return "Das Programm ist eine Verknüpfung (Reparse-Point) — nicht gestartet";
            var who = Untrusted(file.GetAccessControl());
            if (who.Length > 0) return $"Die Programmdatei dürfen nicht nur Administratoren ändern ({who}) — nicht gestartet";
            for (var dir = file.Directory; dir is not null && dir.Parent is not null; dir = dir.Parent)
            {
                if (dir.Attributes.HasFlag(FileAttributes.ReparsePoint)) return $"Der Ordner {dir.FullName} ist eine Verknüpfung (Reparse-Point) — nicht gestartet";
                who = Untrusted(dir.GetAccessControl());
                if (who.Length > 0) return $"Den Ordner {dir.FullName} dürfen nicht nur Administratoren ändern ({who}) — nicht gestartet";
            }
            var fs = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (!string.Equals(FinalPath(fs), full, StringComparison.OrdinalIgnoreCase))
            {
                fs.Dispose();
                return "Der Pfad löst sich auf einen anderen Ort auf — nicht gestartet";
            }
            hold = fs;
            return "";
        }
        catch (Exception ex)
        {
            return $"Berechtigungen nicht prüfbar ({ex.GetType().Name}) — nicht gestartet";
        }
    }

    private static string FinalPath(FileStream fs)
    {
        var buf = new char[1024];
        var n = GetFinalPathNameByHandleW(fs.SafeFileHandle, buf, buf.Length, 0);
        if (n == 0 || n >= buf.Length) return "";
        var p = new string(buf, 0, (int)n);
        const string unc = @"\\?\UNC\", local = @"\\?\";
        if (p.StartsWith(unc, StringComparison.Ordinal)) return "";
        return p.StartsWith(local, StringComparison.Ordinal) ? p[local.Length..] : p;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint GetFinalPathNameByHandleW(Microsoft.Win32.SafeHandles.SafeFileHandle hFile, [Out] char[] lpszFilePath, int cchFilePath, uint dwFlags);

    // Ordner, aus denen gestartet werden darf — aus der Umgebung des Dienstes, nicht vom Server.
    internal static IEnumerable<string> AllowedRoots() => new[]
    {
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
        Environment.GetFolderPath(Environment.SpecialFolder.Windows),
    }.Where(r => !string.IsNullOrEmpty(r));

    private static string SafeName(Process p)
    {
        try { return p.ProcessName; } catch { return ""; }
    }

    private static string CimDate(string cim)
    {
        // 20260923141530.123456+120 → ISO. ManagementDateTimeConverter kennt das Format.
        if (cim.Length < 14) return "";
        try { return ManagementDateTimeConverter.ToDateTime(cim).ToUniversalTime().ToString("o"); }
        catch { return ""; }
    }

    private static string UserName(string sid, Dictionary<string, string> cache)
    {
        if (sid.Length == 0) return "";
        if (cache.TryGetValue(sid, out var n)) return n;
        try { n = new SecurityIdentifier(sid).Translate(typeof(NTAccount)).Value; }
        catch { n = sid; }
        cache[sid] = n;
        return n;
    }

    // --- WTS ------------------------------------------------------------------------------------

    private readonly record struct Entry(string Name, string Sid, int Session, int Threads, int Handles, long Cpu);

    private static Dictionary<int, Entry> Snapshot()
    {
        var result = new Dictionary<int, Entry>();
        int level = 1;
        if (!WTSEnumerateProcessesExW(IntPtr.Zero, ref level, WTS_ANY_SESSION, out var buffer, out var count)) return result;
        try
        {
            var size = Marshal.SizeOf<WTS_PROCESS_INFO_EX>();
            for (var i = 0; i < count; i++)
            {
                var info = Marshal.PtrToStructure<WTS_PROCESS_INFO_EX>(buffer + i * size);
                var name = info.pProcessName == IntPtr.Zero ? "" : Marshal.PtrToStringUni(info.pProcessName) ?? "";
                var sid = "";
                if (info.pUserSid != IntPtr.Zero)
                {
                    try { sid = new SecurityIdentifier(info.pUserSid).Value; } catch { }
                }
                result[info.ProcessId] = new Entry(name, sid, info.SessionId, info.NumberOfThreads, info.HandleCount, info.UserTime + info.KernelTime);
            }
        }
        finally
        {
            WTSFreeMemoryExW(WTS_TYPE_PROCESS_INFO_LEVEL1, buffer, count);
        }
        return result;
    }

    private const int WTS_ANY_SESSION = -2;
    private const int WTS_TYPE_PROCESS_INFO_LEVEL1 = 1;

    [StructLayout(LayoutKind.Sequential)]
    private struct WTS_PROCESS_INFO_EX
    {
        public int SessionId;
        public int ProcessId;
        public IntPtr pProcessName;
        public IntPtr pUserSid;
        public int NumberOfThreads;
        public int HandleCount;
        public int PagefileUsage;
        public int PeakPagefileUsage;
        public int WorkingSetSize;
        public int PeakWorkingSetSize;
        public long UserTime;
        public long KernelTime;
    }

    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool WTSEnumerateProcessesExW(IntPtr hServer, ref int pLevel, int sessionId, out IntPtr ppProcessInfo, out int pCount);

    [DllImport("wtsapi32.dll", SetLastError = true)]
    private static extern bool WTSFreeMemoryExW(int wtsTypeClass, IntPtr pMemory, int numberOfEntries);
}
