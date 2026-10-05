using System.Text.Json.Serialization;

namespace Emha.Collector.Model;

// Das Ausgabeformat ist NICHT frei erfunden: es ist exakt das JSON, das doku/windows-import.js
// heute schon liest (erzeugt bisher von public/export-windows-server.ps1). Dadurch funktioniert
// der Collector in Stufe 1 ohne jede Backend-Änderung — er ist einfach eine bessere Quelle für
// eine Pipeline, die es schon gibt.
//
// Neu gegenüber dem Skript sind ausschließlich die Identitätsfelder (machineGuid, smbiosUuid,
// serialNumber, adObjectGuid). Ältere Exporte haben sie nicht; der Parser behandelt fehlende
// Felder als leer, deshalb ist die Erweiterung rückwärtskompatibel in beide Richtungen.

public sealed class ExportRoot
{
    // 2 = das Format mit vms/printers/dhcpReservations/dnsRecords.
    // 3 = zusätzlich Identitätsfelder und deviceType. Der Parser prüft die Zahl nicht hart, sie ist
    //     für Fehlersuche und für spätere Formatwechsel da.
    // 4 = zusätzlich der Block hardware (Agent 2.9, Inventar-Tiefe). Rückwärtskompatibel: ein Server
    //     ohne Kenntnis des Blocks ignoriert ihn, ein Inventar ohne ihn heißt „älterer Agent“.
    [JsonPropertyName("scriptVersion")] public int ScriptVersion { get; set; } = 4;
    [JsonPropertyName("collector")] public CollectorInfo Collector { get; set; } = new();
    [JsonPropertyName("server")] public ServerInfo Server { get; set; } = new();
    [JsonPropertyName("network")] public NetworkInfo Network { get; set; } = new();
    [JsonPropertyName("users")] public List<UserInfo> Users { get; set; } = new();
    [JsonPropertyName("computers")] public List<ComputerInfo> Computers { get; set; } = new();
    [JsonPropertyName("vms")] public List<VmInfo> Vms { get; set; } = new();
    [JsonPropertyName("printers")] public List<PrinterInfo> Printers { get; set; } = new();
    [JsonPropertyName("dhcpReservations")] public List<DhcpReservationInfo> DhcpReservations { get; set; } = new();
    [JsonPropertyName("dnsRecords")] public List<DnsRecordInfo> DnsRecords { get; set; } = new();
    // Seit 2.8: Grundschutz-Felder (Core/SecurityParse.cs, docs/rmm/grundschutz-felder.md). Fehlt
    // der Block, ist der Agent älter — der Server zeigt dann „unbekannt (ab Agent 2.8)".
    [JsonPropertyName("security")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Core.SecurityInfo? Security { get; set; }
    // Seit 2.9: Inventar-Tiefe (Core/HardwareParse.cs, agent/README.md Abschnitt 2.9). Fehlt der Block,
    // ist der Agent älter (oder --skip hardware) — der Server zeigt dann „nicht gemeldet (ab Agent 2.9)".
    [JsonPropertyName("hardware")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Core.HardwareInfo? Hardware { get; set; }
}

// Was gelaufen ist und was dabei nicht ging. Steht mit im Export, damit beim Review nachvollziehbar
// bleibt, warum eine Liste leer ist — "keine Drucker gefunden" und "Druckerabfrage fehlgeschlagen"
// sehen in den Daten sonst identisch aus.
public sealed class CollectorInfo
{
    [JsonPropertyName("version")] public string Version { get; set; } = "";
    [JsonPropertyName("collectedAt")] public string CollectedAt { get; set; } = "";
    [JsonPropertyName("ranAsAdmin")] public bool RanAsAdmin { get; set; }
    [JsonPropertyName("modules")] public List<ModuleResult> Modules { get; set; } = new();
}

public sealed class ModuleResult
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("status")] public string Status { get; set; } = "";   // ok | skipped | failed
    [JsonPropertyName("detail")] public string Detail { get; set; } = "";
    [JsonPropertyName("items")] public int Items { get; set; }
}

public sealed class ServerInfo
{
    [JsonPropertyName("hostname")] public string Hostname { get; set; } = "";
    [JsonPropertyName("domain")] public string Domain { get; set; } = "";
    [JsonPropertyName("os")] public string Os { get; set; } = "";
    [JsonPropertyName("ipAddresses")] public List<string> IpAddresses { get; set; } = new();
    [JsonPropertyName("macAddresses")] public List<string> MacAddresses { get; set; } = new();
    [JsonPropertyName("manufacturer")] public string Manufacturer { get; set; } = "";
    [JsonPropertyName("model")] public string Model { get; set; } = "";
    [JsonPropertyName("serialNumber")] public string SerialNumber { get; set; } = "";
    [JsonPropertyName("roles")] public List<string> Roles { get; set; } = new();

    // Neu: ohne das würde jedes System als "Server" importiert, auch ein Notebook — der Parser hat
    // den Typ bisher fest verdrahtet, weil das Skript nur auf Servern lief.
    [JsonPropertyName("deviceType")] public string DeviceType { get; set; } = "";

    [JsonPropertyName("machineGuid")] public string MachineGuid { get; set; } = "";
    [JsonPropertyName("smbiosUuid")] public string SmbiosUuid { get; set; } = "";
    [JsonPropertyName("adObjectGuid")] public string AdObjectGuid { get; set; } = "";
}

public sealed class NetworkInfo
{
    [JsonPropertyName("dns")] public string Dns { get; set; } = "";
    [JsonPropertyName("gateway")] public string Gateway { get; set; } = "";
    [JsonPropertyName("ipRangeHint")] public string IpRangeHint { get; set; } = "";
    [JsonPropertyName("dhcpRange")] public string DhcpRange { get; set; } = "";
    [JsonPropertyName("publicIp")] public string PublicIp { get; set; } = "";
    [JsonPropertyName("domainAdmin")] public string DomainAdmin { get; set; } = "";
}

public sealed class UserInfo
{
    [JsonPropertyName("username")] public string Username { get; set; } = "";
    [JsonPropertyName("displayName")] public string DisplayName { get; set; } = "";
    [JsonPropertyName("email")] public string Email { get; set; } = "";
    [JsonPropertyName("title")] public string Title { get; set; } = "";
    [JsonPropertyName("department")] public string Department { get; set; } = "";
    [JsonPropertyName("enabled")] public bool Enabled { get; set; } = true;
    [JsonPropertyName("lastLogon")] public string? LastLogon { get; set; }
    [JsonPropertyName("isAdmin")] public bool IsAdmin { get; set; }
}

public sealed class ComputerInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("ipAddress")] public string IpAddress { get; set; } = "";
    [JsonPropertyName("os")] public string Os { get; set; } = "";
    [JsonPropertyName("description")] public string Description { get; set; } = "";
    [JsonPropertyName("enabled")] public bool Enabled { get; set; } = true;
    [JsonPropertyName("lastLogon")] public string? LastLogon { get; set; }
    [JsonPropertyName("adObjectGuid")] public string AdObjectGuid { get; set; } = "";
}

public sealed class VmInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("state")] public string State { get; set; } = "";
    [JsonPropertyName("cpuCount")] public int? CpuCount { get; set; }
    [JsonPropertyName("memoryGB")] public double? MemoryGB { get; set; }
    [JsonPropertyName("notes")] public string Notes { get; set; } = "";
    [JsonPropertyName("ipAddresses")] public List<string> IpAddresses { get; set; } = new();
    [JsonPropertyName("macAddresses")] public List<string> MacAddresses { get; set; } = new();
    [JsonPropertyName("smbiosUuid")] public string SmbiosUuid { get; set; } = "";
}

public sealed class PrinterInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("ipAddress")] public string IpAddress { get; set; } = "";
    [JsonPropertyName("location")] public string Location { get; set; } = "";
    [JsonPropertyName("driverName")] public string DriverName { get; set; } = "";
    [JsonPropertyName("shared")] public bool Shared { get; set; }
}

public sealed class DhcpReservationInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("ipAddress")] public string IpAddress { get; set; } = "";
    [JsonPropertyName("macAddress")] public string MacAddress { get; set; } = "";
    [JsonPropertyName("description")] public string Description { get; set; } = "";
}

public sealed class DnsRecordInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("ipAddress")] public string IpAddress { get; set; } = "";
}
