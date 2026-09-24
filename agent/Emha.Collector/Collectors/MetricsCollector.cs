using System.Runtime.Versioning;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace Emha.Collector.Collectors;

// Das kleine Paket, das alle fünf Minuten geht.
//
// Absichtlich schmal. Bei 3000 Geräten sind das rund 860.000 Zeilen pro Tag — jedes Feld, das
// hier mitfährt, kostet dauerhaft Platz und Schreiblast. Alles, was sich selten ändert
// (Hardware, Software, AD), gehört ins Vollinventar einmal am Tag und nicht hierher.
//
// Die Auswahl folgt der Frage, die die Geräteansicht beantworten soll: "wie geht es diesem Gerät
// gerade?" Nicht "was ist alles darauf installiert?".
[SupportedOSPlatform("windows")]
internal static class MetricsCollector
{
    // Für den Heartbeat: nur die Neustart-Frage, ohne WMI-Rundgang. Liest dieselben Registry-
    // Schlüssel wie FillPendingReboot, wirft aber nie.
    public static bool PendingRebootQuick()
    {
        try
        {
            using var hklm = Microsoft.Win32.RegistryKey.OpenBaseKey(Microsoft.Win32.RegistryHive.LocalMachine, Microsoft.Win32.RegistryView.Registry64);
            using var cbs = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending");
            if (cbs is not null) return true;
            using var wu = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired");
            if (wu is not null) return true;
            using var sm = hklm.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Session Manager");
            return sm?.GetValue("PendingFileRenameOperations") is not null;
        }
        catch
        {
            return false;
        }
    }

    public static MetricsPayload Collect()
    {
        var m = new MetricsPayload { CollectedAt = DateTime.UtcNow.ToString("o") };

        TryEach(
            () => FillCpu(m),
            () => FillMemory(m),
            () => FillDisks(m),
            () => FillUptime(m),
            () => FillLoggedOnUser(m),
            () => FillPendingReboot(m),
            () => FillSecurity(m),
            () => FillWatch(m),
            () => FillProbes(m),
            () => m.DiskHealth = Tools.HealthTools.Disks(),
            () => m.Vms = Tools.HealthTools.Vms(),
            () => FillSnmp(m));

        return m;
    }

    // Überwachte Dienste und Prozesse (Checks service_running/process_running). Welche, sagt der
    // Server in der Heartbeat-Antwort (Watch.cs); ohne Liste bleibt das Feld weg.
    private static void FillWatch(MetricsPayload m)
    {
        var (services, processes) = Watch.Current();
        if (services.Count == 0 && processes.Count == 0) return;
        var w = new WatchInfo();
        foreach (var name in services)
        {
            try
            {
                using var sc = new System.ServiceProcess.ServiceController(name);
                w.Services[name] = sc.Status.ToString();
            }
            catch (InvalidOperationException)
            {
                w.Services[name] = "Missing";   // Dienst gibt es auf diesem Rechner nicht
            }
        }
        if (processes.Count > 0)
        {
            var running = new HashSet<string>(System.Diagnostics.Process.GetProcesses().Select(p =>
            {
                try { return p.ProcessName; } catch { return ""; } finally { p.Dispose(); }
            }), StringComparer.OrdinalIgnoreCase);
            foreach (var name in processes)
            {
                var bare = name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? name[..^4] : name;
                w.Processes[name] = running.Contains(bare);
            }
        }
        m.Watch = w;
    }

    // Proben (seit 2.6): Ereignisanzeige, Ping, Port, HTTP, Zertifikat — Messung hier, Urteil beim Server.
    private static void FillProbes(MetricsPayload m)
    {
        var probes = Watch.Probes();
        if (probes.Count == 0) return;
        m.Watch ??= new WatchInfo();
        m.Watch.Probes = Tools.ProbeTools.RunAll(probes);
    }

    // SNMP-Ziele, für die dieser Agent Standort-Poller ist (seit 2.6).
    private static void FillSnmp(MetricsPayload m)
    {
        var targets = Watch.Snmp();
        if (targets.Count == 0) return;
        m.Snmp = Tools.SnmpPoller.PollAll(targets);
    }

    // Ein einzelner nicht verfügbarer Anbieter darf nicht das ganze Paket kosten — dann käme ein
    // Gerät, auf dem etwa der Defender-Anbieter fehlt, gar nicht mehr in der Übersicht an.
    private static void TryEach(params Action[] steps)
    {
        foreach (var step in steps)
        {
            try { step(); } catch { }
        }
    }

    // Prozessorlast über die Leistungsindikatoren. Win32_Processor.LoadPercentage wäre der
    // kürzere Weg, liefert aber auf vielen Systemen einen über Minuten gemittelten und damit
    // praktisch immer gleichen Wert.
    private static void FillCpu(MetricsPayload m)
    {
        foreach (var o in Wmi.Query(
            "SELECT PercentProcessorTime FROM Win32_PerfFormattedData_PerfOS_Processor WHERE Name='_Total'"))
        {
            var value = Wmi.Num(o, "PercentProcessorTime");
            if (value.HasValue) m.CpuPercent = Math.Clamp(value.Value, 0, 100);
            return;
        }

        foreach (var o in Wmi.Query("SELECT LoadPercentage FROM Win32_Processor"))
        {
            var value = Wmi.Num(o, "LoadPercentage");
            if (value.HasValue) m.CpuPercent = Math.Clamp(value.Value, 0, 100);
            return;
        }
    }

    private static void FillMemory(MetricsPayload m)
    {
        foreach (var o in Wmi.Query("SELECT TotalVisibleMemorySize, FreePhysicalMemory FROM Win32_OperatingSystem"))
        {
            var totalKb = Wmi.Num(o, "TotalVisibleMemorySize");
            var freeKb = Wmi.Num(o, "FreePhysicalMemory");
            if (totalKb is > 0 && freeKb.HasValue)
            {
                m.MemTotalGb = Math.Round(totalKb.Value / 1048576.0, 1);
                m.MemPercent = Math.Round((1.0 - (double)freeKb.Value / totalKb.Value) * 100, 1);
            }
            return;
        }
    }

    // DriveType 3 = lokale Festplatte. Netzlaufwerke und Wechseldatenträger gehören nicht in die
    // Geräteüberwachung: ein voller USB-Stick ist kein Serverproblem.
    private static void FillDisks(MetricsPayload m)
    {
        foreach (var o in Wmi.Query("SELECT DeviceID, Size, FreeSpace FROM Win32_LogicalDisk WHERE DriveType=3"))
        {
            var size = Wmi.Num(o, "Size");
            var free = Wmi.Num(o, "FreeSpace");
            var id = Wmi.Str(o, "DeviceID");
            if (id.Length == 0 || size is not > 0 || free is null) continue;

            m.Disks.Add(new DiskInfo
            {
                Drive = id,
                TotalGb = Math.Round(size.Value / 1073741824.0, 1),
                FreeGb = Math.Round(free.Value / 1073741824.0, 1),
            });
            if (m.Disks.Count >= 16) break;
        }
    }

    private static void FillUptime(MetricsPayload m)
    {
        foreach (var o in Wmi.Query("SELECT LastBootUpTime FROM Win32_OperatingSystem"))
        {
            // WMI liefert "20260910143000.000000+120" (CIM_DATETIME). Der Anteil vor dem Punkt ist
            // die lokale Zeit; die Zeitzonenangabe dahinter ignorieren wir bewusst, weil die
            // Differenz zur lokalen Jetztzeit gebildet wird — beide im selben Bezug.
            var raw = Wmi.Str(o, "LastBootUpTime");
            if (raw.Length < 14) return;
            if (DateTime.TryParseExact(raw[..14], "yyyyMMddHHmmss", null,
                    System.Globalization.DateTimeStyles.None, out var boot))
            {
                var seconds = (long)(DateTime.Now - boot).TotalSeconds;
                if (seconds > 0) m.UptimeSeconds = seconds;
            }
            return;
        }
    }

    private static void FillLoggedOnUser(MetricsPayload m)
    {
        foreach (var o in Wmi.Query("SELECT UserName FROM Win32_ComputerSystem"))
        {
            m.LoggedOnUser = Wmi.Str(o, "UserName");
            return;
        }
    }

    // Die vier Stellen, an denen Windows einen ausstehenden Neustart vermerkt. Keine ist für sich
    // allein verlässlich — zusammen decken sie die gängigen Fälle ab.
    private static void FillPendingReboot(MetricsPayload m)
    {
        using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);

        bool KeyExists(string path)
        {
            using var key = hklm.OpenSubKey(path);
            return key is not null;
        }

        var pending =
            KeyExists(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending")
            || KeyExists(@"SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired");

        if (!pending)
        {
            using var session = hklm.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Session Manager");
            pending = session?.GetValue("PendingFileRenameOperations") is string[] { Length: > 0 };
        }

        m.PendingReboot = pending;
    }

    private static void FillSecurity(MetricsPayload m)
    {
        // Defender: eigener WMI-Namensraum, existiert nicht, wenn ein anderes Produkt installiert
        // ist. Dann bleibt das Feld leer statt fälschlich "aus" zu melden.
        if (Wmi.NamespaceExists(@"root\Microsoft\Windows\Defender"))
        {
            foreach (var o in Wmi.Query("SELECT AntivirusEnabled, RealTimeProtectionEnabled FROM MSFT_MpComputerStatus",
                         @"root\Microsoft\Windows\Defender"))
            {
                m.DefenderOk = Wmi.Bool(o, "AntivirusEnabled") && Wmi.Bool(o, "RealTimeProtectionEnabled");
                break;
            }
        }

        // Firewall: alle drei Profile müssen an sein, sonst ist die Aussage "Firewall an" irreführend.
        var firewall = PowerShellRunner.Run("Get-NetFirewallProfile | Select-Object Name,Enabled");
        if (firewall is not null)
        {
            var profiles = firewall.Value.EnumerateArray().ToList();
            if (profiles.Count > 0)
            {
                m.FirewallOk = profiles.All(p =>
                {
                    var v = PowerShellRunner.Str(p, "Enabled");
                    return v is "True" or "true" or "1";
                });
            }
        }

        // BitLocker auf dem Systemlaufwerk. Get-BitLockerVolume gibt es nur bei installiertem
        // Feature; ohne das bleibt die Angabe leer statt geraten.
        var bitlocker = PowerShellRunner.Run(
            "Get-BitLockerVolume -MountPoint $env:SystemDrive | Select-Object ProtectionStatus,VolumeStatus");
        if (bitlocker is not null)
        {
            foreach (var v in bitlocker.Value.EnumerateArray())
            {
                var status = PowerShellRunner.Str(v, "ProtectionStatus");
                m.BitLocker = status switch
                {
                    "On" or "1" => "Aktiviert",
                    "Off" or "0" => "Nicht aktiviert",
                    _ => PowerShellRunner.Str(v, "VolumeStatus"),
                };
                break;
            }
        }
    }
}

public sealed class MetricsPayload
{
    [JsonPropertyName("collectedAt")] public string CollectedAt { get; set; } = "";
    [JsonPropertyName("cpuPercent")] public double? CpuPercent { get; set; }
    [JsonPropertyName("memPercent")] public double? MemPercent { get; set; }
    [JsonPropertyName("memTotalGb")] public double? MemTotalGb { get; set; }
    [JsonPropertyName("disks")] public List<DiskInfo> Disks { get; set; } = new();
    [JsonPropertyName("uptimeSeconds")] public long? UptimeSeconds { get; set; }
    [JsonPropertyName("loggedOnUser")] public string LoggedOnUser { get; set; } = "";
    [JsonPropertyName("pendingReboot")] public bool? PendingReboot { get; set; }
    [JsonPropertyName("defenderOk")] public bool? DefenderOk { get; set; }
    [JsonPropertyName("firewallOk")] public bool? FirewallOk { get; set; }
    [JsonPropertyName("bitlocker")] public string BitLocker { get; set; } = "";
    [JsonPropertyName("watch")] public WatchInfo? Watch { get; set; }
    [JsonPropertyName("diskHealth")] public List<Tools.DiskHealthInfo>? DiskHealth { get; set; }
    [JsonPropertyName("vms")] public List<Tools.VmInfo>? Vms { get; set; }
    [JsonPropertyName("snmp")] public List<Tools.SnmpResult>? Snmp { get; set; }
}

public sealed class WatchInfo
{
    [JsonPropertyName("services")] public Dictionary<string, string> Services { get; set; } = new();
    [JsonPropertyName("processes")] public Dictionary<string, bool> Processes { get; set; } = new();
    [JsonPropertyName("probes")] public Dictionary<string, Tools.ProbeResult>? Probes { get; set; }
}

public sealed class DiskInfo
{
    [JsonPropertyName("drive")] public string Drive { get; set; } = "";
    [JsonPropertyName("freeGb")] public double FreeGb { get; set; }
    [JsonPropertyName("totalGb")] public double TotalGb { get; set; }
}
