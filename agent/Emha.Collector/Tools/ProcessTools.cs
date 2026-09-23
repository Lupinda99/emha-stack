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
