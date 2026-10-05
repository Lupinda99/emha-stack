using System.Globalization;
using System.Text;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Emha.Collector.Core;

// Inventar-Tiefe (Agent 2.9, Paket A der Spec agent-29): der Block "hardware" im Vollinventar,
// Formatversion 4 (ExportRoot.ScriptVersion). Nur lesend gesammelt (Collectors/HardwareCollector.cs).
//
// Jeder Teil ist einzeln null, wenn seine Quelle nicht lesbar war (fehlendes Recht, fehlende WMI-Klasse,
// Zeitgrenze) — warum, steht in "notes" (Teil → Grund). Ein leerer Teil heißt dagegen „gibt es nicht“:
// tpm {present:false}, battery {present:false}, monitors []. Ein älterer Agent schickt den Block gar
// nicht; der Server zeigt dann „nicht gemeldet (ab Agent 2.9)“.
//
// Feldnamen camelCase wie in der Spec (der Block security von 2.8 folgt dagegen docs/rmm/grundschutz-
// felder.md mit snake_case). Der Server prüft und begrenzt jedes Feld (doku/lib/hardware-inventory.js).
public sealed class HardwareInfo
{
    [JsonPropertyName("cpu")] public CpuInfo? Cpu { get; set; }
    [JsonPropertyName("memory")] public MemoryInfo? Memory { get; set; }
    [JsonPropertyName("disks")] public List<PhysicalDiskInfo>? Disks { get; set; }
    [JsonPropertyName("nics")] public List<NicInfo>? Nics { get; set; }
    [JsonPropertyName("bios")] public BiosInfo? Bios { get; set; }
    [JsonPropertyName("tpm")] public TpmInfo? Tpm { get; set; }
    // true/false nur auf UEFI mit lesbarem Zustand; null auf BIOS-Start oder ohne Recht.
    [JsonPropertyName("secureBoot")] public bool? SecureBoot { get; set; }
    [JsonPropertyName("battery")] public BatteryInfo? Battery { get; set; }
    [JsonPropertyName("monitors")] public List<MonitorInfo>? Monitors { get; set; }
    [JsonPropertyName("usb")] public List<UsbDeviceInfo>? Usb { get; set; }
    [JsonPropertyName("entra")] public EntraInfo? Entra { get; set; }
    [JsonPropertyName("os")] public OsDetails? Os { get; set; }
    [JsonPropertyName("lastLogon")] public LastLogonInfo? LastLogon { get; set; }
    // Teil → Grund, nur für Teile, die fehlen oder unvollständig sind (z. B. "tpm": "Administratorrechte nötig").
    [JsonPropertyName("notes")] public Dictionary<string, string> Notes { get; set; } = new();
    [JsonPropertyName("collectedAt")] public string CollectedAt { get; set; } = "";
}

public sealed class CpuInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("cores")] public int? Cores { get; set; }
    [JsonPropertyName("logicalProcessors")] public int? LogicalProcessors { get; set; }
    [JsonPropertyName("maxClockMHz")] public int? MaxClockMHz { get; set; }
    [JsonPropertyName("sockets")] public int Sockets { get; set; }
}

public sealed class MemoryInfo
{
    [JsonPropertyName("totalGb")] public double? TotalGb { get; set; }
    // Steckplätze laut Mainboard (Win32_PhysicalMemoryArray.MemoryDevices); null = unbekannt.
    [JsonPropertyName("slotsTotal")] public int? SlotsTotal { get; set; }
    [JsonPropertyName("slots")] public List<MemorySlotInfo> Slots { get; set; } = new();
}

public sealed class MemorySlotInfo
{
    [JsonPropertyName("bankLabel")] public string BankLabel { get; set; } = "";
    [JsonPropertyName("capacityGb")] public double? CapacityGb { get; set; }
    [JsonPropertyName("speedMHz")] public int? SpeedMHz { get; set; }
    [JsonPropertyName("manufacturer")] public string Manufacturer { get; set; } = "";
    [JsonPropertyName("partNumber")] public string PartNumber { get; set; } = "";
}

public sealed class PhysicalDiskInfo
{
    [JsonPropertyName("model")] public string Model { get; set; } = "";
    [JsonPropertyName("serial")] public string Serial { get; set; } = "";
    [JsonPropertyName("sizeGb")] public double? SizeGb { get; set; }
    // SSD | HDD | NVMe | SCM | "" (unbekannt)
    [JsonPropertyName("mediaType")] public string MediaType { get; set; } = "";
    [JsonPropertyName("busType")] public string BusType { get; set; } = "";
    [JsonPropertyName("firmware")] public string Firmware { get; set; } = "";
}

public sealed class NicInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("description")] public string Description { get; set; } = "";
    [JsonPropertyName("mac")] public string Mac { get; set; } = "";
    [JsonPropertyName("ipv4")] public List<string> Ipv4 { get; set; } = new();
    [JsonPropertyName("ipv6")] public List<string> Ipv6 { get; set; } = new();
    [JsonPropertyName("dhcp")] public bool? Dhcp { get; set; }
    [JsonPropertyName("speedMbps")] public long? SpeedMbps { get; set; }
    [JsonPropertyName("up")] public bool Up { get; set; }
    [JsonPropertyName("driverVersion")] public string DriverVersion { get; set; } = "";
}

public sealed class BiosInfo
{
    [JsonPropertyName("vendor")] public string Vendor { get; set; } = "";
    [JsonPropertyName("version")] public string Version { get; set; } = "";
    // JJJJ-MM-TT oder "".
    [JsonPropertyName("releaseDate")] public string ReleaseDate { get; set; } = "";
    [JsonPropertyName("smbiosVersion")] public string SmbiosVersion { get; set; } = "";
    // UEFI | BIOS | "" (GetFirmwareType)
    [JsonPropertyName("firmwareType")] public string FirmwareType { get; set; } = "";
}

public sealed class TpmInfo
{
    [JsonPropertyName("present")] public bool Present { get; set; }
    [JsonPropertyName("version")] public string Version { get; set; } = "";
    // null = nicht lesbar (ohne Administratorrechte nur das Vorhandensein über den Geräte-Manager).
    [JsonPropertyName("ready")] public bool? Ready { get; set; }
    [JsonPropertyName("manufacturer")] public string Manufacturer { get; set; } = "";
}

public sealed class BatteryInfo
{
    [JsonPropertyName("present")] public bool Present { get; set; }
    // mWh
    [JsonPropertyName("designCapacity")] public long? DesignCapacity { get; set; }
    [JsonPropertyName("fullChargeCapacity")] public long? FullChargeCapacity { get; set; }
    [JsonPropertyName("cycleCount")] public int? CycleCount { get; set; }
    [JsonPropertyName("healthPercent")] public int? HealthPercent { get; set; }
}

public sealed class MonitorInfo
{
    [JsonPropertyName("manufacturer")] public string Manufacturer { get; set; } = "";
    [JsonPropertyName("model")] public string Model { get; set; } = "";
    [JsonPropertyName("serial")] public string Serial { get; set; } = "";
    [JsonPropertyName("yearOfManufacture")] public int? YearOfManufacture { get; set; }
    [JsonPropertyName("sizeInches")] public double? SizeInches { get; set; }
}

public sealed class UsbDeviceInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("vendorId")] public string VendorId { get; set; } = "";
    [JsonPropertyName("productId")] public string ProductId { get; set; } = "";
    // hub | storage | hid | printer | audio | other
    [JsonPropertyName("class")] public string Class { get; set; } = "other";
}

public sealed class EntraInfo
{
    // azureAd | hybrid | workplace | none
    [JsonPropertyName("joined")] public string Joined { get; set; } = "none";
    [JsonPropertyName("tenantId")] public string? TenantId { get; set; }
    [JsonPropertyName("tenantName")] public string? TenantName { get; set; }
    [JsonPropertyName("deviceId")] public string? DeviceId { get; set; }
}

public sealed class OsDetails
{
    [JsonPropertyName("edition")] public string Edition { get; set; } = "";
    [JsonPropertyName("displayVersion")] public string DisplayVersion { get; set; } = "";
    [JsonPropertyName("build")] public string Build { get; set; } = "";
    [JsonPropertyName("installDate")] public string? InstallDate { get; set; }
    [JsonPropertyName("lastBootTime")] public string? LastBootTime { get; set; }
    [JsonPropertyName("locale")] public string Locale { get; set; } = "";
    [JsonPropertyName("timeZone")] public string TimeZone { get; set; } = "";
    [JsonPropertyName("netVersions")] public List<string>? NetVersions { get; set; }
    [JsonPropertyName("powershellVersion")] public string PowershellVersion { get; set; } = "";
    [JsonPropertyName("powershellCoreVersion")] public string PowershellCoreVersion { get; set; } = "";
    [JsonPropertyName("officeVersion")] public string OfficeVersion { get; set; } = "";
    [JsonPropertyName("officeProduct")] public string OfficeProduct { get; set; } = "";
    [JsonPropertyName("browsers")] public List<BrowserInfo>? Browsers { get; set; }
    [JsonPropertyName("javaVersions")] public List<string>? JavaVersions { get; set; }
    [JsonPropertyName("windowsFeatures")] public List<string>? WindowsFeatures { get; set; }
    [JsonPropertyName("storeApps")] public List<StoreAppInfo>? StoreApps { get; set; }
}

public sealed class BrowserInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("version")] public string Version { get; set; } = "";
}

public sealed class StoreAppInfo
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("version")] public string Version { get; set; } = "";
    [JsonPropertyName("publisher")] public string Publisher { get; set; } = "";
}

public sealed class LastLogonInfo
{
    [JsonPropertyName("user")] public string User { get; set; } = "";
    [JsonPropertyName("at")] public string At { get; set; } = "";
}

// Reine Auswertung der Rohwerte — ohne WMI, Registry oder Prozesse, damit sie unter Linux testbar ist
// (Emha.Collector.Tests/HardwareParseTests.cs).
internal static class HardwareParse
{
    public const int MaxSlots = 64, MaxDisks = 32, MaxNics = 32, MaxMonitors = 16, MaxUsb = 100,
        MaxFeatures = 300, MaxStoreApps = 300, MaxJava = 20, MaxNet = 40, MaxIps = 8;

    // Text aus WMI/Registry: Steuerzeichen raus, Leerraum zusammengefasst, gekürzt.
    public static string Clean(string? s, int max = 200)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length);
        var space = false;
        foreach (var ch in s)
        {
            if (char.IsControl(ch) || char.IsWhiteSpace(ch) || ch == '\0')
            {
                space = sb.Length > 0;
                continue;
            }
            if (space) sb.Append(' ');
            space = false;
            sb.Append(ch);
        }
        var t = sb.ToString();
        return t.Length <= max ? t : t[..max];
    }

    public static double? Gb(long? bytes, int digits = 1) =>
        bytes is > 0 ? Math.Round(bytes.Value / 1073741824.0, digits) : null;

    // WMI-Zeitstempel (CIM_DATETIME): "20230515000000.000000+000" — die letzten vier Zeichen sind der
    // Versatz zu UTC in MINUTEN (+060 = MEZ). Ergebnis UTC oder null.
    public static DateTime? CimDate(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        var m = Regex.Match(text.Trim(), "^([0-9]{4})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})\\.([0-9]{6})([+-])([0-9]{3})\\z");
        if (!m.Success)
        {
            // Manche BIOS liefern nur das Datum ("20230515") oder Sternchen in den Feldern.
            var d = Regex.Match(text.Trim(), "^([0-9]{4})([0-9]{2})([0-9]{2})");
            if (!d.Success) return null;
            m = d;
        }
        int N(int i) => int.Parse(m.Groups[i].Value, NumberStyles.None, CultureInfo.InvariantCulture);
        try
        {
            var hasTime = m.Groups.Count > 9 && m.Groups[9].Success;
            var t = hasTime
                ? new DateTime(N(1), N(2), N(3), N(4), N(5), N(6), DateTimeKind.Utc)
                : new DateTime(N(1), N(2), N(3), 0, 0, 0, DateTimeKind.Utc);
            if (hasTime)
            {
                var offset = N(9);
                t = m.Groups[8].Value == "+" ? t.AddMinutes(-offset) : t.AddMinutes(offset);
            }
            return t.Year is < 1980 or > 2100 ? null : t;
        }
        catch (ArgumentOutOfRangeException)
        {
            return null;
        }
    }

    public static string IsoDay(DateTime? t) => t is { } v ? v.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : "";
    public static string? IsoTime(DateTime? t) => t is { } v ? v.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture) : null;

    // --- Prozessor -------------------------------------------------------------------------------

    public sealed record CpuRow(string? Name, long? Cores, long? Logical, long? MaxClock);

    // Mehrere Sockel: Name des ersten, Kerne und Threads zusammengezählt.
    public static CpuInfo? Cpu(IEnumerable<CpuRow> rows)
    {
        var list = rows.ToList();
        if (list.Count == 0) return null;
        int? Sum(Func<CpuRow, long?> f) => list.All(r => f(r) is > 0) ? (int)Math.Min(int.MaxValue, list.Sum(r => f(r)!.Value)) : null;
        return new CpuInfo
        {
            Name = Clean(list[0].Name, 120),
            Cores = Sum(r => r.Cores),
            LogicalProcessors = Sum(r => r.Logical),
            MaxClockMHz = list[0].MaxClock is > 0 and < 100000 ? (int)list[0].MaxClock!.Value : null,
            Sockets = list.Count,
        };
    }

    // --- Arbeitsspeicher -------------------------------------------------------------------------

    public sealed record SlotRow(string? BankLabel, string? DeviceLocator, long? CapacityBytes, long? Speed, long? ConfiguredSpeed, string? Manufacturer, string? PartNumber);

    public static MemoryInfo Memory(IEnumerable<SlotRow> rows, long? totalPhysicalBytes, long? slotsTotal)
    {
        var info = new MemoryInfo { SlotsTotal = slotsTotal is > 0 and < 1000 ? (int)slotsTotal.Value : null };
        foreach (var r in rows.Take(MaxSlots))
        {
            // DeviceLocator („DIMM A1“, „ChannelA-DIMM0“) ist die Angabe, die auf dem Mainboard steht;
            // BankLabel („BANK 0“) ist bei vielen Herstellern nur durchnummeriert.
            var locator = Clean(r.DeviceLocator, 60);
            var bank = Clean(r.BankLabel, 60);
            var label = locator.Length > 0 && bank.Length > 0 && !locator.Contains(bank, StringComparison.OrdinalIgnoreCase)
                ? $"{locator} ({bank})" : locator.Length > 0 ? locator : bank;
            var speed = r.ConfiguredSpeed is > 0 ? r.ConfiguredSpeed : r.Speed;
            info.Slots.Add(new MemorySlotInfo
            {
                BankLabel = label,
                CapacityGb = Gb(r.CapacityBytes),
                SpeedMHz = speed is > 0 and < 100000 ? (int)speed.Value : null,
                Manufacturer = MemoryManufacturer(r.Manufacturer),
                PartNumber = Clean(r.PartNumber, 60),
            });
        }
        var sum = info.Slots.Where(s => s.CapacityGb is > 0).Sum(s => s.CapacityGb!.Value);
        info.TotalGb = sum > 0 ? Math.Round(sum, 1) : Gb(totalPhysicalBytes);
        return info;
    }

    // Manche Riegel melden statt des Namens den JEDEC-Code (z. B. „80CE000080CE“ = Samsung). Die
    // häufigsten werden übersetzt, alles andere bleibt, wie es kommt.
    private static readonly Dictionary<string, string> Jedec = new(StringComparer.OrdinalIgnoreCase)
    {
        ["80CE"] = "Samsung", ["00CE"] = "Samsung", ["CE00"] = "Samsung", ["802C"] = "Micron", ["2C00"] = "Micron",
        ["80AD"] = "SK hynix", ["AD00"] = "SK hynix", ["0198"] = "Kingston", ["9801"] = "Kingston", ["04CB"] = "A-DATA",
        ["859B"] = "Crucial", ["9B85"] = "Crucial", ["029E"] = "Corsair", ["04CD"] = "G.Skill", ["0420"] = "Transcend",
    };

    public static string MemoryManufacturer(string? raw)
    {
        var s = Clean(raw, 60);
        var hex = s.StartsWith("0x", StringComparison.OrdinalIgnoreCase) ? s[2..] : s;
        if (hex.Length >= 4 && Regex.IsMatch(hex, "^[0-9A-Fa-f]+$") && Jedec.TryGetValue(hex[..4], out var name)) return name;
        return s;
    }

    // --- Platten ---------------------------------------------------------------------------------

    // MSFT_PhysicalDisk.BusType (Storage-Modul, = Get-PhysicalDisk).
    public static string BusTypeName(long? busType) => busType switch
    {
        1 => "SCSI", 2 => "ATAPI", 3 => "ATA", 4 => "IEEE 1394", 6 => "Fibre Channel", 7 => "USB", 8 => "RAID",
        9 => "iSCSI", 10 => "SAS", 11 => "SATA", 12 => "SD", 13 => "MMC", 14 => "Virtuell", 15 => "Virtuell (Datei)",
        16 => "Speicherplätze", 17 => "NVMe", 18 => "SCM", 19 => "UFS",
        _ => "",
    };

    // Spec: SSD | HDD | NVMe. NVMe-Platten sind SSDs am NVMe-Bus — sie heißen hier nach dem Bus, weil
    // genau das beim Tausch zählt. MSFT_PhysicalDisk.MediaType: 3 HDD, 4 SSD, 5 SCM, 0 unbekannt.
    public static string MediaTypeName(long? mediaType, long? busType)
    {
        if (busType == 17 && mediaType is null or 0 or 4) return "NVMe";
        return mediaType switch { 3 => "HDD", 4 => "SSD", 5 => "SCM", _ => "" };
    }

    // --- Netzwerkadapter -------------------------------------------------------------------------

    // „AA-BB-CC-DD-EE-FF“, „aabbccddeeff“ → „AA:BB:CC:DD:EE:FF“ (wie NetworkCollector und doku). "" bei Unsinn.
    public static string Mac(string? raw)
    {
        var hex = new string((raw ?? "").Where(Uri.IsHexDigit).ToArray()).ToUpperInvariant();
        if (hex.Length != 12 || hex == "000000000000") return "";
        return string.Join(":", Enumerable.Range(0, 6).Select(i => hex.Substring(i * 2, 2)));
    }

    // --- BIOS / Firmware -------------------------------------------------------------------------

    public static string SmbiosVersion(long? major, long? minor) =>
        major is > 0 and < 100 && minor is >= 0 and < 100 ? $"{major}.{minor}" : "";

    // GetFirmwareType: 1 = BIOS, 2 = UEFI.
    public static string FirmwareTypeName(int? type) => type switch { 1 => "BIOS", 2 => "UEFI", _ => "" };

    // Secure Boot: UEFISecureBootEnabled (HKLM\SYSTEM\CurrentControlSet\Control\SecureBoot\State) —
    // lesbar ohne Administratorrechte, anders als Confirm-SecureBootUEFI. Auf BIOS-Start: null.
    public static bool? SecureBoot(string firmwareType, int? uefiSecureBootEnabled)
    {
        if (firmwareType == "BIOS") return null;
        return uefiSecureBootEnabled switch { 1 => true, 0 => false, _ => null };
    }

    // --- TPM -------------------------------------------------------------------------------------

    // Win32_Tpm.SpecVersion „2.0, 0, 1.59“ → „2.0“; Gerätename „Trusted Platform Module 2.0“ → „2.0“.
    public static string TpmVersion(string? specOrName)
    {
        var s = (specOrName ?? "").Trim();
        var m = Regex.Match(s, "^([0-9]+\\.[0-9]+)");
        if (m.Success) return m.Groups[1].Value;
        m = Regex.Match(s, "([0-9]\\.[0-9])\\s*$");
        return m.Success ? m.Groups[1].Value : "";
    }

    // Bereit = eingeschaltet und aktiviert (Werte beim Start); eine unbekannte Besitzübernahme hält nicht auf.
    public static bool? TpmReady(bool? enabled, bool? activated, bool? owned)
    {
        if (enabled is null || activated is null) return null;
        if (enabled == false || activated == false || owned == false) return false;
        return true;
    }

    public static bool LooksLikeTpm(string? name) =>
        !string.IsNullOrWhiteSpace(name) && (name.Contains("Trusted Platform", StringComparison.OrdinalIgnoreCase)
            || Regex.IsMatch(name, "\\bTPM\\b", RegexOptions.IgnoreCase));

    // --- Akku ------------------------------------------------------------------------------------

    // Volle Ladekapazität im Verhältnis zur Nennkapazität, 0–100. Neue Akkus melden gern etwas über 100 %.
    public static int? BatteryHealth(long? design, long? full)
    {
        if (design is not > 0 || full is not >= 0) return null;
        var pct = (int)Math.Round(full.Value * 100.0 / design.Value);
        return Math.Clamp(pct, 0, 100);
    }

    // --- Monitore --------------------------------------------------------------------------------

    // WmiMonitorID liefert die EDID-Texte als UInt16-Felder mit Nullen am Ende.
    public static string WmiChars(object? value)
    {
        if (value is not Array arr) return "";
        var sb = new StringBuilder();
        foreach (var o in arr)
        {
            int c;
            try { c = Convert.ToInt32(o, CultureInfo.InvariantCulture); } catch { continue; }
            if (c == 0) break;
            if (c is >= 32 and < 0xD800) sb.Append((char)c);
        }
        return Clean(sb.ToString(), 60);
    }

    // Bildschirmdiagonale aus der Bildgröße in cm (EDID Byte 21/22, WmiMonitorBasicDisplayParams).
    public static double? DiagonalInches(long? hCm, long? vCm)
    {
        if (hCm is not > 0 || vCm is not > 0 || hCm > 500 || vCm > 500) return null;
        return Math.Round(Math.Sqrt(hCm.Value * hCm.Value + vCm.Value * vCm.Value) / 2.54, 1);
    }

    // Baujahr: EDID Byte 17 + 1990; Byte 16 = 0xFF heißt „Modelljahr“ statt Herstellungswoche.
    public static int? ManufactureYear(long? year) => year is >= 1990 and <= 2100 ? (int)year.Value : null;

    // Herstellerkennung (PNP-ID, drei Buchstaben) → Name für die häufigsten Marken.
    private static readonly Dictionary<string, string> PnpVendors = new(StringComparer.OrdinalIgnoreCase)
    {
        ["DEL"] = "Dell", ["SAM"] = "Samsung", ["SEC"] = "Samsung", ["LEN"] = "Lenovo", ["HWP"] = "HP", ["HPN"] = "HP",
        ["ACI"] = "ASUS", ["AUS"] = "ASUS", ["GSM"] = "LG", ["LGD"] = "LG Display", ["AOC"] = "AOC", ["BNQ"] = "BenQ",
        ["PHL"] = "Philips", ["ENC"] = "Eizo", ["FUS"] = "Fujitsu", ["ACR"] = "Acer", ["VSC"] = "ViewSonic",
        ["IVM"] = "Iiyama", ["NEC"] = "NEC", ["SNY"] = "Sony", ["APP"] = "Apple", ["MSI"] = "MSI", ["GBT"] = "Gigabyte",
        ["HWV"] = "Huawei", ["AUO"] = "AU Optronics", ["BOE"] = "BOE", ["CMN"] = "Chimei Innolux", ["SHP"] = "Sharp",
        ["MS_"] = "Microsoft", ["MSF"] = "Microsoft", ["TSB"] = "Toshiba", ["WAC"] = "Wacom", ["XMI"] = "Xiaomi",
    };

    public static string VendorName(string? pnpId)
    {
        var id = Clean(pnpId, 10);
        return id.Length == 3 && PnpVendors.TryGetValue(id, out var name) ? name : id;
    }

    // Rohe EDID (128 Byte und mehr) → Monitor. Für den Rückfall über die Registry, wenn root\wmi fehlt.
    public static MonitorInfo? DecodeEdid(byte[]? edid)
    {
        if (edid is null || edid.Length < 128) return null;
        ReadOnlySpan<byte> header = stackalloc byte[] { 0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00 };
        if (!edid.AsSpan(0, 8).SequenceEqual(header)) return null;
        // Byte 8–9: drei Buchstaben zu je 5 Bit, 1 = 'A'.
        var w = (edid[8] << 8) | edid[9];
        var code = new string(new[] { (char)('A' - 1 + ((w >> 10) & 0x1F)), (char)('A' - 1 + ((w >> 5) & 0x1F)), (char)('A' - 1 + (w & 0x1F)) });
        if (!code.All(c => c is >= 'A' and <= 'Z' or '_')) code = "";
        var product = (edid[11] << 8) | edid[10];
        var numericSerial = BitConverter.ToUInt32(edid, 12);
        string name = "", serial = "";
        // Vier Deskriptoren zu 18 Byte ab 54: 00 00 00 FC = Name, 00 00 00 FF = Seriennummer (Text).
        for (var i = 54; i + 18 <= 126; i += 18)
        {
            if (edid[i] != 0 || edid[i + 1] != 0 || edid[i + 2] != 0) continue;
            var text = DescriptorText(edid.AsSpan(i + 5, 13));
            if (edid[i + 3] == 0xFC) name = text;
            else if (edid[i + 3] == 0xFF) serial = text;
        }
        if (serial.Length == 0 && numericSerial != 0 && numericSerial != 0x01010101) serial = numericSerial.ToString(CultureInfo.InvariantCulture);
        var year = edid[17] > 0 ? 1990 + edid[17] : (int?)null;
        return new MonitorInfo
        {
            Manufacturer = VendorName(code),
            Model = name.Length > 0 ? name : (code.Length > 0 ? $"{code}{product:X4}" : ""),
            Serial = serial,
            YearOfManufacture = ManufactureYear(year),
            SizeInches = DiagonalInches(edid[21], edid[22]),
        };
    }

    private static string DescriptorText(ReadOnlySpan<byte> bytes)
    {
        var sb = new StringBuilder();
        foreach (var b in bytes)
        {
            if (b == 0x0A) break;
            if (b is >= 32 and < 127) sb.Append((char)b);
        }
        return Clean(sb.ToString(), 60);
    }

    // --- USB -------------------------------------------------------------------------------------

    public sealed record PnpRow(string? Name, string? PnpDeviceId, string? PnpClass, string? Service);

    private static readonly Regex UsbId = new("^USB\\\\VID_([0-9A-F]{4})&PID_([0-9A-F]{4})(&MI_[0-9A-F]{2})?", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    // Klasse nach dem Treiberdienst (sprachunabhängig), hilfsweise nach PNPClass. Nur die fünf aus der
    // Spec werden benannt, alles andere ist "other".
    public static string UsbClass(string? service, string? pnpClass, string? name)
    {
        var s = (service ?? "").Trim().ToLowerInvariant();
        var c = (pnpClass ?? "").Trim().ToLowerInvariant();
        if (s == "usbstor" || s == "uaspstor" || c == "diskdrive") return "storage";
        if (s == "usbprint" || c == "printer") return "printer";
        if (s.StartsWith("usbaudio", StringComparison.Ordinal) || c is "media" or "audioendpoint") return "audio";
        if (s is "hidusb" or "kbdhid" or "mouhid" || c is "hidclass" or "keyboard" or "mouse") return "hid";
        if (s.StartsWith("usbhub", StringComparison.Ordinal) || (c == "usb" && (name ?? "").Contains("hub", StringComparison.OrdinalIgnoreCase))) return "hub";
        return "other";
    }

    private static int ClassRank(string cls) => cls switch { "storage" => 0, "printer" => 1, "audio" => 2, "hid" => 3, "hub" => 4, _ => 5 };

    private static readonly string[] GenericNames =
    {
        "usb composite device", "usb-verbundgerät", "usb-verbundgeraet", "usb input device", "usb-eingabegerät",
        "usb-eingabegeraet", "generic usb hub", "usb-hub (allgemein)", "usb root hub",
    };

    // Ein USB-Gerät erscheint als Verbundgerät plus je Schnittstelle (&MI_xx) ein Eintrag. Je VID/PID
    // ein Eintrag: der aussagekräftigste Name, die „stärkste“ Klasse.
    public static List<UsbDeviceInfo> UsbDevices(IEnumerable<PnpRow> rows)
    {
        var groups = new Dictionary<string, (UsbDeviceInfo Info, int Rank, bool Generic)>(StringComparer.OrdinalIgnoreCase);
        foreach (var r in rows)
        {
            var m = UsbId.Match(r.PnpDeviceId ?? "");
            if (!m.Success) continue;
            var vid = m.Groups[1].Value.ToUpperInvariant();
            var pid = m.Groups[2].Value.ToUpperInvariant();
            var name = Clean(r.Name, 120);
            var cls = UsbClass(r.Service, r.PnpClass, name);
            var generic = name.Length == 0 || GenericNames.Contains(name.ToLowerInvariant());
            var key = $"{vid}:{pid}";
            if (!groups.TryGetValue(key, out var g))
            {
                if (groups.Count >= MaxUsb) continue;
                groups[key] = (new UsbDeviceInfo { Name = name, VendorId = vid, ProductId = pid, Class = cls }, ClassRank(cls), generic);
                continue;
            }
            var rank = ClassRank(cls);
            if (rank < g.Rank) { g.Info.Class = cls; g.Rank = rank; }
            if (g.Generic && !generic) { g.Info.Name = name; g.Generic = false; }
            groups[key] = g;
        }
        return groups.Values.Select(g => g.Info)
            .OrderBy(u => ClassRank(u.Class)).ThenBy(u => u.Name, StringComparer.OrdinalIgnoreCase).ToList();
    }

    // --- Entra ID (dsregcmd /status) -------------------------------------------------------------

    // Zeilen „      AzureAdJoined : YES“. Die Schlüssel sind auch auf deutschem Windows englisch.
    public static EntraInfo? Dsregcmd(string? output)
    {
        if (string.IsNullOrWhiteSpace(output)) return null;
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var raw in output.Split('\n'))
        {
            var line = raw.Trim();
            var i = line.IndexOf(" : ", StringComparison.Ordinal);
            if (i <= 0) continue;
            var key = line[..i].Trim();
            if (key.Length == 0 || key.Contains(' ') || values.ContainsKey(key)) continue;
            values[key] = line[(i + 3)..].Trim();
        }
        if (!values.ContainsKey("AzureAdJoined") && !values.ContainsKey("DomainJoined")) return null;
        bool Yes(string k) => values.TryGetValue(k, out var v) && v.Equals("YES", StringComparison.OrdinalIgnoreCase);
        var joined = Yes("AzureAdJoined") ? (Yes("DomainJoined") ? "hybrid" : "azureAd") : Yes("WorkplaceJoined") ? "workplace" : "none";
        string? Guid(string k) => values.TryGetValue(k, out var v) && System.Guid.TryParse(v, out var g) ? g.ToString("D") : null;
        string? Text(string k) => values.TryGetValue(k, out var v) && Clean(v, 120) is { Length: > 0 } t && !t.Equals("N/A", StringComparison.OrdinalIgnoreCase) ? t : null;
        var info = new EntraInfo { Joined = joined };
        if (joined is "azureAd" or "hybrid" or "workplace")
        {
            info.TenantId = Guid("TenantId");
            info.TenantName = Text("TenantName");
            info.DeviceId = Guid("DeviceId");
        }
        return info;
    }

    // --- Betriebssystem und Laufzeiten -----------------------------------------------------------

    // NDP\v4\Full\Release → Versionsnummer (Microsoft: „Determine which .NET Framework versions are installed“).
    public static string NetFrameworkVersion(long? release) => release switch
    {
        >= 533320 => "4.8.1",
        >= 528040 => "4.8",
        >= 461808 => "4.7.2",
        >= 461308 => "4.7.1",
        >= 460798 => "4.7",
        >= 394802 => "4.6.2",
        >= 394254 => "4.6.1",
        >= 393295 => "4.6",
        >= 379893 => "4.5.2",
        >= 378675 => "4.5.1",
        >= 378389 => "4.5",
        _ => "",
    };

    private static readonly Regex VersionLike = new("^[0-9]+(\\.[0-9]+)+([._-][0-9A-Za-z.+-]+)?\\z", RegexOptions.CultureInvariant);

    public static bool IsVersion(string? s) => !string.IsNullOrWhiteSpace(s) && s.Length <= 40 && VersionLike.IsMatch(s.Trim());

    // Unterschlüssel einer Java-Registry-Familie („1.8“, „1.8.0_401“) → nur die genauesten Angaben.
    public static List<string> JavaVersions(IEnumerable<(string Label, string Version)> found)
    {
        var all = found.Where(f => IsVersion(f.Version)).Select(f => (f.Label, Version: f.Version.Trim())).Distinct().ToList();
        return all.Where(a => !all.Any(b => b.Label == a.Label && b.Version.Length > a.Version.Length
                && b.Version.StartsWith(a.Version, StringComparison.Ordinal)))
            .Select(a => $"{a.Label} {a.Version}")
            .OrderBy(s => s, StringComparer.OrdinalIgnoreCase)
            .Take(MaxJava).ToList();
    }

    // Get-AppxPackage.Publisher „CN=Microsoft Corporation, O=…“ → „Microsoft Corporation“.
    public static string PublisherName(string? dn)
    {
        var s = (dn ?? "").Trim();
        var m = Regex.Match(s, "(?:^|,\\s*)CN=(\"[^\"]*\"|[^,]*)", RegexOptions.IgnoreCase);
        var cn = m.Success ? m.Groups[1].Value.Trim().Trim('"') : s;
        return Clean(cn, 120);
    }

    // Store-Apps: je Name die höchste Version (mehrere Benutzer), sortiert, begrenzt.
    public static List<StoreAppInfo> StoreApps(IEnumerable<StoreAppInfo> apps)
    {
        var best = new Dictionary<string, StoreAppInfo>(StringComparer.OrdinalIgnoreCase);
        foreach (var a in apps)
        {
            var name = Clean(a.Name, 120);
            if (name.Length == 0) continue;
            var item = new StoreAppInfo { Name = name, Version = Clean(a.Version, 40), Publisher = PublisherName(a.Publisher) };
            if (!best.TryGetValue(name, out var cur) || CompareVersion(item.Version, cur.Version) > 0) best[name] = item;
        }
        return best.Values.OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase).Take(MaxStoreApps).ToList();
    }

    public static int CompareVersion(string? a, string? b)
    {
        var pa = (a ?? "").Split('.'); var pb = (b ?? "").Split('.');
        for (var i = 0; i < Math.Max(pa.Length, pb.Length); i++)
        {
            long.TryParse(i < pa.Length ? pa[i] : "0", NumberStyles.None, CultureInfo.InvariantCulture, out var x);
            long.TryParse(i < pb.Length ? pb[i] : "0", NumberStyles.None, CultureInfo.InvariantCulture, out var y);
            if (x != y) return x.CompareTo(y);
        }
        return 0;
    }

    // --- Letzte interaktive Anmeldung (Ereignis 4624) --------------------------------------------

    // Logon-Typ 2 (an der Konsole), 10 (Remotedesktop), 11 (zwischengespeichert). Nicht: Systemkonten,
    // Computerkonten ($), Fenster-Manager (DWM-n) und Schriftarttreiber (UMFD-n) — die melden sich bei
    // jedem Start ebenfalls mit Typ 2 an.
    public static bool CountsAsInteractive(string? logonType, string? sid, string? user, string? domain)
    {
        if (logonType is not ("2" or "10" or "11")) return false;
        var u = (user ?? "").Trim();
        var d = (domain ?? "").Trim();
        if (u.Length == 0 || u == "-" || u.EndsWith('$')) return false;
        if (sid is "S-1-5-18" or "S-1-5-19" or "S-1-5-20") return false;
        if (d.Equals("Window Manager", StringComparison.OrdinalIgnoreCase) || d.Equals("Font Driver Host", StringComparison.OrdinalIgnoreCase)
            || d.Equals("NT AUTHORITY", StringComparison.OrdinalIgnoreCase) || d.Equals("NT-AUTORITÄT", StringComparison.OrdinalIgnoreCase)) return false;
        if (u.StartsWith("DWM-", StringComparison.OrdinalIgnoreCase) || u.StartsWith("UMFD-", StringComparison.OrdinalIgnoreCase)) return false;
        return true;
    }

    public static string LogonName(string? user, string? domain)
    {
        var u = Clean(user, 120);
        var d = Clean(domain, 120);
        return d.Length > 0 ? $"{d}\\{u}" : u;
    }
}
