using System.Runtime.Versioning;
using System.Text.Json;
using Emha.Collector.Model;

namespace Emha.Collector.Collectors;

// Die drei rollengebundenen Quellen. Alle nur dann, wenn die Rolle auf diesem System installiert ist
// — "nicht vorhanden" ist hier der Normalfall und kein Fehler.
[SupportedOSPlatform("windows")]
internal static class RoleCollectors
{
    // --- DHCP ---------------------------------------------------------------------------------
    // Reservierungen sind die wertvollste Einzelquelle im ganzen Export: Name, IP und MAC in einem,
    // und zwar für genau die Geräte (Drucker, NAS, Kassen), die weder im AD stehen noch sich im
    // Netzwerk-Scan mit brauchbarem Namen melden.
    public static int CollectDhcp(ExportRoot export)
    {
        var scopes = PowerShellRunner.Run("Get-DhcpServerv4Scope | Select-Object ScopeId,StartRange,EndRange,Name");
        if (scopes is null) return 0;

        var ranges = new List<string>();
        foreach (var s in scopes.Value.EnumerateArray())
        {
            var start = PowerShellRunner.Str(s, "StartRange");
            var end = PowerShellRunner.Str(s, "EndRange");
            if (start.Length > 0 && end.Length > 0) ranges.Add($"{start} - {end}");
        }
        if (ranges.Count > 0) export.Network.DhcpRange = string.Join(", ", ranges);

        var reservations = PowerShellRunner.Run(
            "Get-DhcpServerv4Scope | ForEach-Object { Get-DhcpServerv4Reservation -ScopeId $_.ScopeId } | " +
            "Select-Object IPAddress,ClientId,Name,Description");
        if (reservations is null) return 0;

        var count = 0;
        foreach (var r in reservations.Value.EnumerateArray())
        {
            var ip = PowerShellRunner.Str(r, "IPAddress");
            if (ip.Length == 0) continue;
            export.DhcpReservations.Add(new DhcpReservationInfo
            {
                Name = PowerShellRunner.Str(r, "Name"),
                IpAddress = ip,
                // ClientId ist die MAC in Windows-Schreibweise ("00-1a-2b-..."); normalizeMac in
                // windows-import.js bringt jede Variante auf die doku-Form.
                MacAddress = PowerShellRunner.Str(r, "ClientId"),
                Description = PowerShellRunner.Str(r, "Description"),
            });
            count++;
        }
        return count;
    }

    // --- DNS ----------------------------------------------------------------------------------
    // Die schwächste Quelle: ein A-Eintrag beweist nur, dass ein Name irgendwann vergeben wurde.
    // Deshalb steht sie beim Zusammenführen ganz hinten und füllt nur Lücken.
    public static int CollectDns(ExportRoot export)
    {
        var zones = PowerShellRunner.Run(
            "Get-DnsServerZone | Where-Object { -not $_.IsReverseLookupZone -and -not $_.IsAutoCreated } | Select-Object ZoneName");
        if (zones is null) return 0;

        var count = 0;
        foreach (var z in zones.Value.EnumerateArray())
        {
            var zone = PowerShellRunner.Str(z, "ZoneName");
            if (zone.Length == 0) continue;

            var records = PowerShellRunner.Run(
                $"Get-DnsServerResourceRecord -ZoneName '{zone.Replace("'", "''")}' -RRType A | " +
                "Select-Object HostName,@{N='Ip';E={$_.RecordData.IPv4Address.IPAddressToString}}");
            if (records is null) continue;

            foreach (var rec in records.Value.EnumerateArray())
            {
                var host = PowerShellRunner.Str(rec, "HostName");
                var ip = PowerShellRunner.Str(rec, "Ip");
                if (host.Length == 0 || ip.Length == 0) continue;
                // "@" ist der Zonenursprung selbst und kein Gerät; "*" ein Platzhaltereintrag.
                if (host == "@" || host.StartsWith("*", StringComparison.Ordinal)) continue;
                // DomainDnsZones/ForestDnsZones und die AD-Diensteinträge sind Infrastruktur.
                if (host.Contains("DnsZones", StringComparison.OrdinalIgnoreCase)) continue;

                export.DnsRecords.Add(new DnsRecordInfo { Name = host, IpAddress = ip });
                count++;
            }
        }
        return count;
    }

    // --- Hyper-V ------------------------------------------------------------------------------
    // VMs werden als eigene Geräte dokumentiert und beim Commit über device_relations an ihren Host
    // gehängt. Die SMBIOS-UUID der VM wird mitgenommen: sie ist dieselbe, die der Collector INNERHALB
    // der VM lesen würde — damit finden Host-Sicht und Gast-Sicht desselben Systems zusammen, statt
    // als zwei Geräte zu enden.
    public static int CollectHyperV(ExportRoot export)
    {
        var vms = PowerShellRunner.Run(
            "Get-VM | Select-Object Name,State,ProcessorCount,Notes," +
            "@{N='MemoryGB';E={[math]::Round($_.MemoryStartup/1GB,1)}}," +
            "@{N='Macs';E={@($_.NetworkAdapters.MacAddress)}}," +
            "@{N='Ips';E={@($_.NetworkAdapters.IPAddresses | Where-Object { $_ -match '^\\d+\\.' })}}");
        if (vms is null) return 0;

        // BIOSGUID getrennt holen und über den Namen zuordnen. Get-VM legt den Wert nicht offen, und
        // ihn in eine berechnete Eigenschaft zu quetschen hätte den Namen der jeweiligen VM im
        // inneren Ausdruck gebraucht — der dort nicht verfügbar ist. Eine zweite Abfrage ist
        // langweiliger und funktioniert.
        var biosGuids = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var settings = PowerShellRunner.Run(
            "Get-CimInstance -Namespace root\\virtualization\\v2 -ClassName Msvm_VirtualSystemSettingData | " +
            "Where-Object { $_.VirtualSystemType -eq 'Microsoft:Hyper-V:System:Realized' } | " +
            "Select-Object ElementName,BIOSGUID");
        if (settings is not null)
        {
            foreach (var s in settings.Value.EnumerateArray())
            {
                var n = PowerShellRunner.Str(s, "ElementName");
                var g = PowerShellRunner.Str(s, "BIOSGUID").Trim('{', '}');
                if (n.Length > 0 && g.Length > 0) biosGuids[n] = g;
            }
        }

        var count = 0;
        foreach (var v in vms.Value.EnumerateArray())
        {
            var name = PowerShellRunner.Str(v, "Name");
            if (name.Length == 0) continue;

            var vm = new VmInfo
            {
                Name = name,
                State = PowerShellRunner.Str(v, "State"),
                CpuCount = (int?)PowerShellRunner.Num(v, "ProcessorCount"),
                MemoryGB = PowerShellRunner.Num(v, "MemoryGB"),
                Notes = PowerShellRunner.Str(v, "Notes"),
                SmbiosUuid = biosGuids.TryGetValue(name, out var guid) ? guid : "",
            };
            vm.MacAddresses.AddRange(PowerShellRunner.StrList(v, "Macs"));
            vm.IpAddresses.AddRange(PowerShellRunner.StrList(v, "Ips"));
            export.Vms.Add(vm);
            count++;
        }
        return count;
    }

    // --- Drucker ------------------------------------------------------------------------------
    // Hier reicht WMI: Win32_Printer ist ein normaler Instanzprovider, anders als die
    // methodenbasierten Rollen-Klassen weiter oben.
    public static int CollectPrinters(ExportRoot export)
    {
        // Portname -> IP. Nur TCP/IP-Ports haben eine; ein Drucker an LPT oder als reiner
        // Dateidruck hat keine und gehört auch nicht in die Netzwerkdokumentation.
        var portIps = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in Wmi.Query("SELECT Name, HostAddress FROM Win32_TCPIPPrinterPort"))
        {
            var portName = Wmi.Str(p, "Name");
            var host = Wmi.Str(p, "HostAddress");
            if (portName.Length > 0 && host.Length > 0) portIps[portName] = host;
        }

        var count = 0;
        foreach (var o in Wmi.Query("SELECT Name, PortName, Location, DriverName, Shared, Network FROM Win32_Printer"))
        {
            var name = Wmi.Str(o, "Name");
            var port = Wmi.Str(o, "PortName");
            if (name.Length == 0 || port.Length == 0) continue;
            if (!portIps.TryGetValue(port, out var ip))
            {
                // Manche Treiber tragen die IP direkt als Portnamen ein ("IP_192.168.1.50").
                var guess = port.StartsWith("IP_", StringComparison.OrdinalIgnoreCase) ? port[3..] : "";
                if (System.Net.IPAddress.TryParse(guess, out _)) ip = guess; else continue;
            }

            export.Printers.Add(new PrinterInfo
            {
                Name = name,
                IpAddress = ip,
                Location = Wmi.Str(o, "Location"),
                DriverName = Wmi.Str(o, "DriverName"),
                Shared = Wmi.Bool(o, "Shared"),
            });
            count++;
        }
        return count;
    }
}
