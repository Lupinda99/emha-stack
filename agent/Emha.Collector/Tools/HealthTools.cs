using System.Runtime.Versioning;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Emha.Collector.Tools;

// Hardware- und Virtualisierungszustand für das Messwertpaket (seit 2.6):
//   Festplatten  Zustand laut Storage-Subsystem (HealthStatus, entspricht SMART-Urteil), dazu
//                Temperatur, Verschleiß und nicht korrigierbare Lesefehler, soweit die Platte sie meldet
//   Hyper-V      VMs mit Zustand, Laufzeit und ob sie IMMER automatisch starten (Start; nicht
//                StartIfRunning — die sind bewusst mal aus) — nur, wenn der
//                Hyper-V-Verwaltungsdienst (vmms) existiert
// Beides über PowerShell (Storage- und Hyper-V-Module), gepuffert: Platten 15 min, VMs 4 min — das
// Messwertpaket geht alle 5 min und soll nicht jedes Mal zwei PowerShell-Prozesse starten.
[SupportedOSPlatform("windows")]
internal static class HealthTools
{
    private static (DateTime At, List<DiskHealthInfo>? Value) _disks;
    private static (DateTime At, List<VmInfo>? Value) _vms;

    private const string DiskScript = @"
Get-PhysicalDisk | ForEach-Object {
  $rc = $null
  try { $rc = $_ | Get-StorageReliabilityCounter } catch {}
  [pscustomobject]@{
    name = [string]$_.FriendlyName
    media = [string]$_.MediaType
    health = [string]$_.HealthStatus
    op = (@($_.OperationalStatus) -join ',')
    sizeGb = [math]::Round($_.Size / 1GB, 0)
    temp = if ($rc) { $rc.Temperature } else { $null }
    wear = if ($rc) { $rc.Wear } else { $null }
    readErrors = if ($rc) { $rc.ReadErrorsUncorrected } else { $null }
    hours = if ($rc) { $rc.PowerOnHours } else { $null }
  }
}";

    private const string VmScript = @"
Get-VM | ForEach-Object {
  [pscustomobject]@{
    name = [string]$_.Name
    state = [string]$_.State
    uptimeSec = [int64]$_.Uptime.TotalSeconds
    cpu = [int]$_.CPUUsage
    memMb = [int64]($_.MemoryAssigned / 1MB)
    autoStart = ([string]$_.AutomaticStartAction -eq 'Start')
    heartbeat = [string]$_.Heartbeat
    replication = [string]$_.ReplicationHealth
  }
}";

    public static List<DiskHealthInfo>? Disks()
    {
        if (_disks.Value is not null && DateTime.UtcNow - _disks.At < TimeSpan.FromMinutes(15)) return _disks.Value;
        var json = PowerShellRunner.Run(DiskScript, TimeSpan.FromSeconds(60), out _);
        if (json is null) return _disks.Value;
        var list = new List<DiskHealthInfo>();
        foreach (var d in Items(json.Value))
        {
            list.Add(new DiskHealthInfo
            {
                Name = PowerShellRunner.Str(d, "name"), Media = PowerShellRunner.Str(d, "media"),
                Health = PowerShellRunner.Str(d, "health"), Operational = PowerShellRunner.Str(d, "op"),
                SizeGb = PowerShellRunner.Num(d, "sizeGb"), Temperature = PowerShellRunner.Num(d, "temp"),
                Wear = PowerShellRunner.Num(d, "wear"), ReadErrors = PowerShellRunner.Num(d, "readErrors"),
                PowerOnHours = PowerShellRunner.Num(d, "hours"),
            });
            if (list.Count >= 32) break;
        }
        _disks = (DateTime.UtcNow, list);
        return list;
    }

    public static List<VmInfo>? Vms()
    {
        if (_vms.Value is not null && DateTime.UtcNow - _vms.At < TimeSpan.FromMinutes(4)) return _vms.Value;
        try
        {
            using var sc = new System.ServiceProcess.ServiceController("vmms");
            _ = sc.Status;   // wirft, wenn es den Dienst nicht gibt
        }
        catch
        {
            return null;
        }
        var json = PowerShellRunner.Run(VmScript, TimeSpan.FromSeconds(60), out _);
        if (json is null) return _vms.Value;
        var list = new List<VmInfo>();
        foreach (var v in Items(json.Value))
        {
            list.Add(new VmInfo
            {
                Name = PowerShellRunner.Str(v, "name"), State = PowerShellRunner.Str(v, "state"),
                UptimeSec = (long?)PowerShellRunner.Num(v, "uptimeSec"), Cpu = PowerShellRunner.Num(v, "cpu"),
                MemMb = (long?)PowerShellRunner.Num(v, "memMb"),
                AutoStart = v.TryGetProperty("autoStart", out var a) && a.ValueKind == JsonValueKind.True,
                Heartbeat = PowerShellRunner.Str(v, "heartbeat"), Replication = PowerShellRunner.Str(v, "replication"),
            });
            if (list.Count >= 100) break;
        }
        _vms = (DateTime.UtcNow, list);
        return list;
    }

    private static IEnumerable<JsonElement> Items(JsonElement e) =>
        e.ValueKind == JsonValueKind.Array ? e.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.Object) : Enumerable.Empty<JsonElement>();
}

public sealed class DiskHealthInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("media")] public string Media { get; set; } = "";
    [JsonPropertyName("health")] public string Health { get; set; } = "";
    [JsonPropertyName("operational")] public string Operational { get; set; } = "";
    [JsonPropertyName("sizeGb")] public double? SizeGb { get; set; }
    [JsonPropertyName("temperature")] public double? Temperature { get; set; }
    [JsonPropertyName("wear")] public double? Wear { get; set; }
    [JsonPropertyName("readErrors")] public double? ReadErrors { get; set; }
    [JsonPropertyName("powerOnHours")] public double? PowerOnHours { get; set; }
}

public sealed class VmInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("state")] public string State { get; set; } = "";
    [JsonPropertyName("uptimeSec")] public long? UptimeSec { get; set; }
    [JsonPropertyName("cpu")] public double? Cpu { get; set; }
    [JsonPropertyName("memMb")] public long? MemMb { get; set; }
    [JsonPropertyName("autoStart")] public bool AutoStart { get; set; }
    [JsonPropertyName("heartbeat")] public string Heartbeat { get; set; } = "";
    [JsonPropertyName("replication")] public string Replication { get; set; } = "";
}
