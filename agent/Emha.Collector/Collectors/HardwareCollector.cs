using System.Collections.Concurrent;
using System.Diagnostics;
using System.Diagnostics.Eventing.Reader;
using System.Management;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using System.Xml.Linq;
using Emha.Collector.Core;
using Microsoft.Win32;

namespace Emha.Collector.Collectors;

// Inventar-Tiefe (Agent 2.9, Spec agent-29 Paket A): der Block "hardware" — Prozessor, Speicherriegel,
// physische Platten, Netzwerkadapter, BIOS, TPM, Secure Boot, Akku, Monitore, USB, Entra ID,
// Betriebssystem-Details mit Laufzeiten/Office/Browsern/Store-Apps und die letzte interaktive Anmeldung.
//
// Nur lesend. Keine Netzwerkzugriffe, nichts wird am Gerät verändert. Jeder Teil läuft einzeln und
// fehlertolerant: ein fehlendes Recht, eine fehlende WMI-Klasse oder eine Zeitgrenze kostet genau diesen
// Teil (null + Grund in notes), nie den Block und nie das Inventar. Die Teile laufen parallel; was nach
// dem Budget (10 s, Spec „Laufzeitbudget +10 s“) nicht fertig ist, bleibt leer. Jede WMI-Abfrage hat
// zusätzlich eine eigene Zeitgrenze, die beiden Prozesse (dsregcmd, PowerShell für die Store-Apps)
// ebenso.
//
// Bewusst nativ statt über PowerShell, wo es geht (Muster SecurityCollector): Get-PhysicalDisk und
// Get-NetAdapter sind dieselben CIM-Klassen (MSFT_PhysicalDisk, MSFT_NetAdapter); Secure Boot steht in
// der Registry (Confirm-SecureBootUEFI braucht Administratorrechte); .NET, PowerShell, Office, Java und
// Browser liefern Registry und Dateiversionen. PowerShell bleibt nur für Get-AppxPackage.
[SupportedOSPlatform("windows")]
internal static class HardwareCollector
{
    private static readonly TimeSpan Budget = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan QueryTimeout = TimeSpan.FromSeconds(6);
    private const string NoAdmin = "kein Zugriff (Administratorrechte nötig)";

    public static (HardwareInfo Info, int Parts) Collect()
    {
        var watch = Stopwatch.StartNew();
        var notes = new ConcurrentDictionary<string, string>(StringComparer.Ordinal);
        var info = new HardwareInfo();

        // Jede Quelle ein eigener Task mit eigenem Ergebnis. Zugewiesen wird erst nach dem Warten — ein
        // Teil, der nach dem Budget noch läuft, schreibt so nie in einen Block, der schon gesendet wird.
        var cpu = Run("cpu", Cpu, notes);
        var memory = Run("memory", Memory, notes);
        var disks = Run("disks", Disks, notes);
        var nics = Run("nics", () => Nics(notes), notes);
        var bios = Run("bios", Bios, notes);
        var tpm = Run("tpm", () => Tpm(notes), notes);
        var battery = Run("battery", () => Battery(notes), notes);
        var monitors = Run("monitors", Monitors, notes);
        var usb = Run("usb", Usb, notes);
        var entra = Run("entra", Entra, notes);
        var os = Run("os", () => OsBase(notes), notes);
        var features = Run("windowsFeatures", WindowsFeatures, notes);
        var apps = Run("storeApps", () => StoreApps(notes), notes);
        var logon = Run("lastLogon", () => LastLogon(notes), notes);

        T? Take<T>(Task<T?> task, string key) where T : class
        {
            if (!task.IsCompleted)
            {
                var left = Budget - watch.Elapsed;
                if (left <= TimeSpan.Zero || !((IAsyncResult)task).AsyncWaitHandle.WaitOne(left))
                {
                    notes.TryAdd(key, $"keine Antwort in {Budget.TotalSeconds:0} s");
                    return null;
                }
            }
            return task.IsCompletedSuccessfully ? task.Result : null;
        }

        info.Cpu = Take(cpu, "cpu");
        info.Memory = Take(memory, "memory");
        info.Disks = Take(disks, "disks");
        info.Nics = Take(nics, "nics");
        info.Bios = Take(bios, "bios");
        info.Tpm = Take(tpm, "tpm");
        var batteryInfo = Take(battery, "battery");
        info.Battery = batteryInfo;
        info.Monitors = Take(monitors, "monitors");
        info.Usb = Take(usb, "usb");
        info.Entra = Take(entra, "entra");
        info.Os = Take(os, "os");
        info.LastLogon = Take(logon, "lastLogon");
        var featureList = Take(features, "windowsFeatures");
        var appList = Take(apps, "storeApps");
        if (info.Os is not null)
        {
            info.Os.WindowsFeatures = featureList;
            info.Os.StoreApps = appList;
        }

        // Secure Boot hängt an der Firmware-Art (BIOS → null) und liest nur einen Registry-Wert.
        try
        {
            var fw = info.Bios?.FirmwareType ?? HardwareParse.FirmwareTypeName(FirmwareType());
            var value = Dword(@"SYSTEM\CurrentControlSet\Control\SecureBoot\State", "UEFISecureBootEnabled");
            info.SecureBoot = HardwareParse.SecureBoot(fw, value);
            if (info.SecureBoot is null) notes.TryAdd("secureBoot", fw == "BIOS" ? "BIOS-Start (kein UEFI)" : "Zustand nicht lesbar");
        }
        catch (Exception ex)
        {
            notes.TryAdd("secureBoot", Reason(ex));
        }

        info.Notes = notes.OrderBy(n => n.Key, StringComparer.Ordinal).ToDictionary(n => n.Key, n => n.Value, StringComparer.Ordinal);
        info.CollectedAt = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", System.Globalization.CultureInfo.InvariantCulture);
        var parts = new object?[] { info.Cpu, info.Memory, info.Disks, info.Nics, info.Bios, info.Tpm, info.SecureBoot, info.Battery,
            info.Monitors, info.Usb, info.Entra, info.Os, info.LastLogon }.Count(p => p is not null);
        if (watch.Elapsed > Budget + TimeSpan.FromSeconds(1)) info.Notes.TryAdd("laufzeit", $"{watch.Elapsed.TotalSeconds:0.0} s");
        return (info, parts);
    }

    // LongRunning = je Teil ein eigener Thread statt des Threadpools: die Teile blockieren (WMI, dsregcmd,
    // PowerShell, Ereignisprotokoll), und auf einem Server mit ein, zwei Kernen gibt der Pool zusätzliche Threads
    // nur nach und nach frei — die letzten Teile starteten dann erst kurz vor dem Budget und blieben leer.
    private static Task<T?> Run<T>(string key, Func<T?> part, ConcurrentDictionary<string, string> notes) where T : class =>
        Task.Factory.StartNew(() =>
        {
            try
            {
                return part();
            }
            catch (Exception ex)
            {
                notes.TryAdd(key, Reason(ex));
                return null;
            }
        }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);

    // Gründe in Worten — ohne Stapel und ohne Pfade.
    internal static string Reason(Exception ex) => ex switch
    {
        UnauthorizedAccessException or System.Security.SecurityException => NoAdmin,
        ManagementException me when me.ErrorCode == ManagementStatus.AccessDenied => NoAdmin,
        ManagementException me when me.ErrorCode is ManagementStatus.InvalidClass or ManagementStatus.InvalidNamespace
            or ManagementStatus.NotFound or ManagementStatus.NotSupported or ManagementStatus.ProviderLoadFailure => "auf diesem System nicht verfügbar",
        ManagementException me when me.ErrorCode == ManagementStatus.Timedout => "Zeitgrenze erreicht",
        COMException ce when (uint)ce.HResult == 0x80041003 || (uint)ce.HResult == 0x80070005 => NoAdmin,
        EventLogException when ex.Message.Contains("Zugriff", StringComparison.OrdinalIgnoreCase) || ex.Message.Contains("access", StringComparison.OrdinalIgnoreCase) => NoAdmin,
        _ => Shorten(ex.Message),
    };

    private static string Shorten(string s)
    {
        var line = HardwareParse.Clean(s, 400);
        return line.Length <= 160 ? line : line[..160] + "…";
    }

    private static IEnumerable<ManagementObject> Query(string wql, string ns = @"root\cimv2") => Wmi.Query(wql, ns, QueryTimeout);

    // --- Prozessor, Speicher -----------------------------------------------------------------------

    private static CpuInfo? Cpu() =>
        HardwareParse.Cpu(Query("SELECT Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed FROM Win32_Processor")
            .Select(o => new HardwareParse.CpuRow(Wmi.Str(o, "Name"), Wmi.Num(o, "NumberOfCores"), Wmi.Num(o, "NumberOfLogicalProcessors"), Wmi.Num(o, "MaxClockSpeed")))
            .ToList());

    private static MemoryInfo? Memory()
    {
        var rows = Query("SELECT BankLabel, DeviceLocator, Capacity, Speed, ConfiguredClockSpeed, Manufacturer, PartNumber FROM Win32_PhysicalMemory")
            .Select(o => new HardwareParse.SlotRow(Wmi.Str(o, "BankLabel"), Wmi.Str(o, "DeviceLocator"), Wmi.Num(o, "Capacity"),
                Wmi.Num(o, "Speed"), Wmi.Num(o, "ConfiguredClockSpeed"), Wmi.Str(o, "Manufacturer"), Wmi.Str(o, "PartNumber")))
            .ToList();
        long? total = null;
        foreach (var o in Query("SELECT TotalPhysicalMemory FROM Win32_ComputerSystem")) { total = Wmi.Num(o, "TotalPhysicalMemory"); break; }
        long? slots = null;
        try
        {
            // Use 3 = Systemspeicher (nicht Grafik- oder Flash-Speicher).
            var arrays = Query("SELECT MemoryDevices, Use FROM Win32_PhysicalMemoryArray").Where(o => Wmi.Num(o, "Use") is 3 or null).ToList();
            if (arrays.Count > 0 && arrays.All(o => Wmi.Num(o, "MemoryDevices") is > 0)) slots = arrays.Sum(o => Wmi.Num(o, "MemoryDevices")!.Value);
        }
        catch
        {
            // Zahl der Steckplätze ist Beiwerk.
        }
        return HardwareParse.Memory(rows, total, slots);
    }

    // --- Platten -----------------------------------------------------------------------------------

    private static List<PhysicalDiskInfo>? Disks()
    {
        const string ns = @"root\Microsoft\Windows\Storage";
        if (Wmi.NamespaceExists(ns))
        {
            return Query("SELECT FriendlyName, Model, SerialNumber, Size, MediaType, BusType, FirmwareVersion FROM MSFT_PhysicalDisk", ns)
                .Take(HardwareParse.MaxDisks)
                .Select(o =>
                {
                    var model = Wmi.Str(o, "Model");
                    return new PhysicalDiskInfo
                    {
                        Model = HardwareParse.Clean(model.Length > 0 ? model : Wmi.Str(o, "FriendlyName"), 120),
                        Serial = HardwareParse.Clean(Wmi.Str(o, "SerialNumber"), 80),
                        SizeGb = HardwareParse.Gb(Wmi.Num(o, "Size"), 0),
                        MediaType = HardwareParse.MediaTypeName(Wmi.Num(o, "MediaType"), Wmi.Num(o, "BusType")),
                        BusType = HardwareParse.BusTypeName(Wmi.Num(o, "BusType")),
                        Firmware = HardwareParse.Clean(Wmi.Str(o, "FirmwareVersion"), 40),
                    };
                })
                .OrderBy(d => d.Model, StringComparer.OrdinalIgnoreCase).ToList();
        }
        // Rückfall ohne Storage-Anbieter: Win32_DiskDrive kennt keinen Medientyp.
        return Query("SELECT Model, SerialNumber, Size, InterfaceType, FirmwareRevision FROM Win32_DiskDrive")
            .Take(HardwareParse.MaxDisks)
            .Select(o => new PhysicalDiskInfo
            {
                Model = HardwareParse.Clean(Wmi.Str(o, "Model"), 120), Serial = HardwareParse.Clean(Wmi.Str(o, "SerialNumber"), 80),
                SizeGb = HardwareParse.Gb(Wmi.Num(o, "Size"), 0), BusType = HardwareParse.Clean(Wmi.Str(o, "InterfaceType"), 20),
                Firmware = HardwareParse.Clean(Wmi.Str(o, "FirmwareRevision"), 40),
            }).ToList();
    }

    // --- Netzwerkadapter ---------------------------------------------------------------------------

    private static List<NicInfo>? Nics(ConcurrentDictionary<string, string> notes)
    {
        // Adressen und DHCP über System.Net (ohne Rechte, wie NetworkCollector); Adapter, Treiber und
        // „physisch“ über MSFT_NetAdapter (= Get-NetAdapter).
        var byGuid = new Dictionary<string, NetworkInterface>(StringComparer.OrdinalIgnoreCase);
        foreach (var n in NetworkInterface.GetAllNetworkInterfaces()) byGuid[n.Id.Trim('{', '}')] = n;

        var list = new List<NicInfo>();
        const string ns = @"root\StandardCimv2";
        try
        {
            foreach (var o in Query("SELECT Name, InterfaceDescription, PermanentAddress, Speed, MediaConnectState, DriverVersionString, Virtual, HardwareInterface, ConnectorPresent, InterfaceGuid FROM MSFT_NetAdapter", ns))
            {
                var isVirtual = o["Virtual"] is bool v && v;
                var hardware = o["HardwareInterface"] is bool h && h;
                var connector = o["ConnectorPresent"] is bool c && c;
                if (isVirtual || !(hardware || connector)) continue;
                var nic = new NicInfo
                {
                    Name = HardwareParse.Clean(Wmi.Str(o, "Name"), 120),
                    Description = HardwareParse.Clean(Wmi.Str(o, "InterfaceDescription"), 200),
                    Mac = HardwareParse.Mac(Wmi.Str(o, "PermanentAddress")),
                    Up = Wmi.Num(o, "MediaConnectState") == 1,
                    DriverVersion = HardwareParse.Clean(Wmi.Str(o, "DriverVersionString"), 60),
                };
                var speed = Wmi.Num(o, "Speed");
                if (nic.Up && speed is > 0 and < 1_000_000_000_000) nic.SpeedMbps = speed / 1_000_000;
                if (byGuid.TryGetValue(Wmi.Str(o, "InterfaceGuid").Trim('{', '}'), out var ni))
                {
                    // MacAddress ist bei Get-NetAdapter nur eine Skript-Eigenschaft (keine CIM-Spalte, die
                    // Abfrage scheiterte daran) — fehlt PermanentAddress, gilt die Adresse des Stapels.
                    if (nic.Mac.Length == 0) nic.Mac = HardwareParse.Mac(ni.GetPhysicalAddress().ToString());
                    AddAddresses(nic, ni);
                }
                list.Add(nic);
                if (list.Count >= HardwareParse.MaxNics) break;
            }
            return list.OrderByDescending(n => n.Up).ThenBy(n => n.Name, StringComparer.OrdinalIgnoreCase).ToList();
        }
        catch (ManagementException ex) when (list.Count == 0)
        {
            // Ohne MSFT_NetAdapter (sehr altes System): nur System.Net, ohne Treiberversion.
            notes.TryAdd("nics", $"ohne Treiberversion ({Reason(ex)})");
        }
        foreach (var ni in byGuid.Values)
        {
            if (ni.NetworkInterfaceType is NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel) continue;
            var d = ni.Description ?? "";
            if (d.Contains("Virtual", StringComparison.OrdinalIgnoreCase) || d.Contains("Hyper-V", StringComparison.OrdinalIgnoreCase)) continue;
            var nic = new NicInfo
            {
                Name = HardwareParse.Clean(ni.Name, 120), Description = HardwareParse.Clean(d, 200),
                Mac = HardwareParse.Mac(ni.GetPhysicalAddress().ToString()), Up = ni.OperationalStatus == OperationalStatus.Up,
            };
            if (nic.Up && ni.Speed > 0) nic.SpeedMbps = ni.Speed / 1_000_000;
            AddAddresses(nic, ni);
            list.Add(nic);
            if (list.Count >= HardwareParse.MaxNics) break;
        }
        return list;
    }

    private static void AddAddresses(NicInfo nic, NetworkInterface ni)
    {
        try
        {
            var props = ni.GetIPProperties();
            foreach (var ua in props.UnicastAddresses)
            {
                var a = ua.Address;
                if (a.AddressFamily == AddressFamily.InterNetwork && nic.Ipv4.Count < HardwareParse.MaxIps) nic.Ipv4.Add(a.ToString());
                else if (a.AddressFamily == AddressFamily.InterNetworkV6 && !a.IsIPv6LinkLocal && !System.Net.IPAddress.IsLoopback(a) && nic.Ipv6.Count < HardwareParse.MaxIps)
                    nic.Ipv6.Add(a.ToString());
            }
            try { nic.Dhcp = props.GetIPv4Properties()?.IsDhcpEnabled; } catch { nic.Dhcp = null; }
        }
        catch
        {
            // Adapter ohne IP-Stapel (abgeschaltet): keine Adressen.
        }
    }

    // --- BIOS, TPM, Akku ---------------------------------------------------------------------------

    [DllImport("kernel32.dll")]
    private static extern bool GetFirmwareType(out int firmwareType);

    private static int? FirmwareType()
    {
        try { return GetFirmwareType(out var t) ? t : null; } catch { return null; }
    }

    private static BiosInfo? Bios()
    {
        foreach (var o in Query("SELECT Manufacturer, SMBIOSBIOSVersion, ReleaseDate, SMBIOSMajorVersion, SMBIOSMinorVersion FROM Win32_BIOS"))
        {
            return new BiosInfo
            {
                Vendor = HardwareParse.Clean(Wmi.Str(o, "Manufacturer"), 120),
                Version = HardwareParse.Clean(Wmi.Str(o, "SMBIOSBIOSVersion"), 80),
                ReleaseDate = HardwareParse.IsoDay(HardwareParse.CimDate(Wmi.Str(o, "ReleaseDate"))),
                SmbiosVersion = HardwareParse.SmbiosVersion(Wmi.Num(o, "SMBIOSMajorVersion"), Wmi.Num(o, "SMBIOSMinorVersion")),
                FirmwareType = HardwareParse.FirmwareTypeName(FirmwareType()),
            };
        }
        return null;
    }

    private static TpmInfo? Tpm(ConcurrentDictionary<string, string> notes)
    {
        try
        {
            foreach (var o in Query("SELECT SpecVersion, ManufacturerIdTxt, IsEnabled_InitialValue, IsActivated_InitialValue, IsOwned_InitialValue FROM Win32_Tpm", @"root\cimv2\Security\MicrosoftTpm"))
            {
                bool? B(string p) { try { return o[p] is bool b ? b : null; } catch { return null; } }
                return new TpmInfo
                {
                    Present = true,
                    Version = HardwareParse.TpmVersion(Wmi.Str(o, "SpecVersion")),
                    Ready = HardwareParse.TpmReady(B("IsEnabled_InitialValue"), B("IsActivated_InitialValue"), B("IsOwned_InitialValue")),
                    Manufacturer = HardwareParse.Clean(Wmi.Str(o, "ManufacturerIdTxt"), 20),
                };
            }
            return new TpmInfo { Present = false };
        }
        catch (Exception ex) when (Reason(ex) == NoAdmin || ex is ManagementException)
        {
            // Ohne Administratorrechte gibt Win32_Tpm nichts her. Das Vorhandensein steht aber im
            // Geräte-Manager (Klasse SecurityDevices) — Bereitschaft bleibt dann unbekannt.
            foreach (var o in Query("SELECT Name FROM Win32_PnPEntity WHERE PNPClass = 'SecurityDevices'"))
            {
                var name = Wmi.Str(o, "Name");
                if (!HardwareParse.LooksLikeTpm(name)) continue;
                notes.TryAdd("tpm", $"Bereitschaft: {Reason(ex)}");
                return new TpmInfo { Present = true, Version = HardwareParse.TpmVersion(name) };
            }
            notes.TryAdd("tpm", Reason(ex));
            return null;
        }
    }

    private static BatteryInfo? Battery(ConcurrentDictionary<string, string> notes)
    {
        var count = Query("SELECT DeviceID FROM Win32_Battery").Count();
        if (count == 0) return new BatteryInfo { Present = false };
        var b = new BatteryInfo { Present = true };
        long? Sum(string cls, string prop)
        {
            var values = Query($"SELECT {prop} FROM {cls}", @"root\wmi").Select(o => Wmi.Num(o, prop)).ToList();
            return values.Count > 0 && values.All(v => v is > 0) ? values.Sum(v => v!.Value) : null;
        }
        try
        {
            b.DesignCapacity = Sum("BatteryStaticData", "DesignedCapacity");
            b.FullChargeCapacity = Sum("BatteryFullChargedCapacity", "FullChargedCapacity");
            b.HealthPercent = HardwareParse.BatteryHealth(b.DesignCapacity, b.FullChargeCapacity);
        }
        catch (Exception ex)
        {
            notes.TryAdd("battery", $"Kapazität: {Reason(ex)}");
        }
        try
        {
            var cycles = Query("SELECT CycleCount FROM BatteryCycleCount", @"root\wmi").Select(o => Wmi.Num(o, "CycleCount")).FirstOrDefault(v => v is >= 0);
            b.CycleCount = cycles is >= 0 and < 100000 ? (int)cycles.Value : null;
        }
        catch
        {
            // Viele Akkus melden keine Ladezyklen — das ist kein Fehler.
        }
        return b;
    }

    // --- Monitore ----------------------------------------------------------------------------------

    private static List<MonitorInfo>? Monitors()
    {
        try
        {
            var sizes = new Dictionary<string, double?>(StringComparer.OrdinalIgnoreCase);
            try
            {
                foreach (var o in Query("SELECT InstanceName, MaxHorizontalImageSize, MaxVerticalImageSize FROM WmiMonitorBasicDisplayParams", @"root\wmi"))
                    sizes[Wmi.Str(o, "InstanceName")] = HardwareParse.DiagonalInches(Wmi.Num(o, "MaxHorizontalImageSize"), Wmi.Num(o, "MaxVerticalImageSize"));
            }
            catch
            {
                // Größe ist Beiwerk.
            }
            var list = new List<MonitorInfo>();
            foreach (var o in Query("SELECT InstanceName, ManufacturerName, UserFriendlyName, SerialNumberID, ProductCodeID, YearOfManufacture, Active FROM WmiMonitorID", @"root\wmi"))
            {
                if (o["Active"] is bool active && !active) continue;
                var code = HardwareParse.WmiChars(o["ManufacturerName"]);
                var name = HardwareParse.WmiChars(o["UserFriendlyName"]);
                var serial = HardwareParse.WmiChars(o["SerialNumberID"]);
                list.Add(new MonitorInfo
                {
                    Manufacturer = HardwareParse.VendorName(code),
                    Model = name.Length > 0 ? name : $"{code}{HardwareParse.WmiChars(o["ProductCodeID"])}",
                    Serial = serial == "0" ? "" : serial,
                    YearOfManufacture = HardwareParse.ManufactureYear(Wmi.Num(o, "YearOfManufacture")),
                    SizeInches = sizes.TryGetValue(Wmi.Str(o, "InstanceName"), out var s) ? s : null,
                });
                if (list.Count >= HardwareParse.MaxMonitors) break;
            }
            return list;
        }
        catch (ManagementException)
        {
            return MonitorsFromEdid();
        }
    }

    // Rückfall ohne root\wmi: die rohe EDID der angeschlossenen Monitore aus der Registry.
    private static List<MonitorInfo> MonitorsFromEdid()
    {
        var list = new List<MonitorInfo>();
        using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        foreach (var o in Query("SELECT PNPDeviceID FROM Win32_PnPEntity WHERE PNPClass = 'Monitor'"))
        {
            var id = Wmi.Str(o, "PNPDeviceID");
            if (id.Length == 0 || id.Contains("..", StringComparison.Ordinal)) continue;
            using var key = hklm.OpenSubKey($@"SYSTEM\CurrentControlSet\Enum\{id}\Device Parameters");
            if (HardwareParse.DecodeEdid(key?.GetValue("EDID") as byte[]) is { } m) list.Add(m);
            if (list.Count >= HardwareParse.MaxMonitors) break;
        }
        return list;
    }

    // --- USB ---------------------------------------------------------------------------------------

    private static List<UsbDeviceInfo>? Usb() =>
        HardwareParse.UsbDevices(Query("SELECT Name, PNPDeviceID, PNPClass, Service FROM Win32_PnPEntity WHERE PNPDeviceID LIKE 'USB%'")
            .Select(o => new HardwareParse.PnpRow(Wmi.Str(o, "Name"), Wmi.Str(o, "PNPDeviceID"), Wmi.Str(o, "PNPClass"), Wmi.Str(o, "Service")))
            .ToList());

    // --- Entra ID ----------------------------------------------------------------------------------

    [DllImport("kernel32.dll")]
    private static extern uint GetOEMCP();

    private static EntraInfo? Entra()
    {
        var exe = Path.Combine(Environment.SystemDirectory, "dsregcmd.exe");
        if (!File.Exists(exe)) throw new FileNotFoundException("dsregcmd.exe fehlt");
        // Die Ausgabe kommt in der OEM-Codepage der Konsole (850 auf deutschem Windows).
        Encoding enc;
        try
        {
            Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
            enc = Encoding.GetEncoding((int)GetOEMCP());
        }
        catch
        {
            enc = Encoding.Latin1;
        }
        var psi = new ProcessStartInfo(exe, "/status")
        {
            RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true,
            StandardOutputEncoding = enc, StandardErrorEncoding = enc,
        };
        using var p = Process.Start(psi) ?? throw new InvalidOperationException("dsregcmd ließ sich nicht starten");
        var stdout = p.StandardOutput.ReadToEndAsync();
        _ = p.StandardError.ReadToEndAsync();
        if (!p.WaitForExit(8000))
        {
            try { p.Kill(entireProcessTree: true); } catch { }
            throw new TimeoutException("dsregcmd: keine Antwort in 8 s");
        }
        return HardwareParse.Dsregcmd(stdout.GetAwaiter().GetResult()) ?? throw new InvalidOperationException("dsregcmd: Ausgabe nicht lesbar");
    }

    // --- Betriebssystem, Laufzeiten, Office, Browser -----------------------------------------------

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetSystemDefaultLocaleName(StringBuilder name, int size);

    private static OsDetails? OsBase(ConcurrentDictionary<string, string> notes)
    {
        var os = new OsDetails();
        foreach (var o in Query("SELECT InstallDate, LastBootUpTime, BuildNumber FROM Win32_OperatingSystem"))
        {
            os.InstallDate = HardwareParse.IsoTime(HardwareParse.CimDate(Wmi.Str(o, "InstallDate")));
            os.LastBootTime = HardwareParse.IsoTime(HardwareParse.CimDate(Wmi.Str(o, "LastBootUpTime")));
            os.Build = HardwareParse.Clean(Wmi.Str(o, "BuildNumber"), 20);
            break;
        }
        using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        using (var cv = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
        {
            os.Edition = HardwareParse.Clean(cv?.GetValue("EditionID")?.ToString(), 60);
            os.DisplayVersion = HardwareParse.Clean((cv?.GetValue("DisplayVersion") ?? cv?.GetValue("ReleaseId"))?.ToString(), 20);
            if (cv?.GetValue("UBR") is int ubr && os.Build.Length > 0) os.Build = $"{os.Build}.{ubr}";
        }
        try
        {
            var sb = new StringBuilder(85);
            if (GetSystemDefaultLocaleName(sb, sb.Capacity) > 0) os.Locale = HardwareParse.Clean(sb.ToString(), 20);
        }
        catch
        {
            // Ohne Gebietsschema bleibt das Feld leer.
        }
        try { os.TimeZone = HardwareParse.Clean(TimeZoneInfo.Local.Id, 80); } catch { }

        void Part(string key, Action action)
        {
            try { action(); } catch (Exception ex) { notes.TryAdd(key, Reason(ex)); }
        }
        Part("netVersions", () => os.NetVersions = NetVersions(hklm));
        Part("powershell", () =>
        {
            using var ps = hklm.OpenSubKey(@"SOFTWARE\Microsoft\PowerShell\3\PowerShellEngine");
            os.PowershellVersion = HardwareParse.Clean(ps?.GetValue("PowerShellVersion")?.ToString(), 40);
            using var core = hklm.OpenSubKey(@"SOFTWARE\Microsoft\PowerShellCore\InstalledVersions");
            var versions = (core?.GetSubKeyNames() ?? Array.Empty<string>())
                .Select(n => { using var k = core!.OpenSubKey(n); return k?.GetValue("SemanticVersion")?.ToString() ?? ""; })
                .Where(HardwareParse.IsVersion).ToList();
            os.PowershellCoreVersion = versions.OrderByDescending(v => v, Comparer<string>.Create(HardwareParse.CompareVersion)).FirstOrDefault() ?? "";
        });
        Part("office", () =>
        {
            using var c2r = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Office\ClickToRun\Configuration");
            os.OfficeVersion = HardwareParse.Clean(c2r?.GetValue("VersionToReport")?.ToString(), 40);
            os.OfficeProduct = HardwareParse.Clean(c2r?.GetValue("ProductReleaseIds")?.ToString(), 120);
        });
        Part("browsers", () => os.Browsers = Browsers());
        Part("java", () => os.JavaVersions = JavaVersions());
        return os;
    }

    private static List<string> NetVersions(RegistryKey hklm)
    {
        var list = new List<string>();
        using (var v35 = hklm.OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v3.5"))
            if (v35?.GetValue("Install") is int i && i == 1) list.Add("Framework 3.5");
        using (var v4 = hklm.OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full"))
        {
            var release = v4?.GetValue("Release") is int r ? r : (long?)null;
            if (HardwareParse.NetFrameworkVersion(release) is { Length: > 0 } v) list.Add($"Framework {v}");
        }
        // .NET (Core) und seine Geschwister: die Ordner unter dotnet\shared — dasselbe, was
        // `dotnet --list-runtimes` liest, ohne einen Prozess zu starten.
        var roots = new[] { (Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), ""), (Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), " (x86)") };
        var frameworks = new[] { ("Microsoft.NETCore.App", ".NET"), ("Microsoft.WindowsDesktop.App", ".NET Desktop"), ("Microsoft.AspNetCore.App", "ASP.NET Core") };
        foreach (var (root, suffix) in roots.Where(r => r.Item1.Length > 0).Distinct())
        {
            foreach (var (dir, label) in frameworks)
            {
                var path = Path.Combine(root, "dotnet", "shared", dir);
                if (!Directory.Exists(path)) continue;
                foreach (var v in Directory.GetDirectories(path).Select(Path.GetFileName).Where(HardwareParse.IsVersion)
                             .OrderBy(v => v, Comparer<string?>.Create((a, b) => HardwareParse.CompareVersion(a, b))))
                    list.Add($"{label} {v}{suffix}");
            }
        }
        return list.Distinct().Take(HardwareParse.MaxNet).ToList();
    }

    // Maschinenweit installierte Browser über die Dateiversion der EXE (Installationen nur im Benutzer-
    // profil — Chrome ohne Administratorrechte — fehlen bewusst: dort liest der Dienst nicht mit).
    private static List<BrowserInfo> Browsers()
    {
        var pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        var candidates = new (string Name, string[] Paths)[]
        {
            ("Google Chrome", new[] { Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"), Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe") }),
            ("Microsoft Edge", new[] { Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"), Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe") }),
            ("Mozilla Firefox", new[] { Path.Combine(pf, @"Mozilla Firefox\firefox.exe"), Path.Combine(pf86, @"Mozilla Firefox\firefox.exe") }),
        };
        var list = new List<BrowserInfo>();
        foreach (var (name, paths) in candidates)
        {
            var exe = paths.FirstOrDefault(File.Exists);
            if (exe is null) continue;
            var version = HardwareParse.Clean(FileVersionInfo.GetVersionInfo(exe).ProductVersion, 40);
            list.Add(new BrowserInfo { Name = name, Version = version });
        }
        return list;
    }

    private static List<string> JavaVersions()
    {
        var families = new (string Path, string Label)[]
        {
            (@"SOFTWARE\JavaSoft\Java Runtime Environment", "JRE"), (@"SOFTWARE\JavaSoft\JRE", "JRE"),
            (@"SOFTWARE\JavaSoft\Java Development Kit", "JDK"), (@"SOFTWARE\JavaSoft\JDK", "JDK"),
            (@"SOFTWARE\Eclipse Adoptium\JRE", "Temurin JRE"), (@"SOFTWARE\Eclipse Adoptium\JDK", "Temurin JDK"),
            (@"SOFTWARE\Eclipse Foundation\JDK", "Temurin JDK"), (@"SOFTWARE\Microsoft\JDK", "Microsoft JDK"),
            (@"SOFTWARE\Azul Systems\Zulu", "Zulu"),
        };
        var found = new List<(string, string)>();
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view);
            foreach (var (path, label) in families)
            {
                using var key = hklm.OpenSubKey(path);
                if (key is null) continue;
                foreach (var sub in key.GetSubKeyNames())
                {
                    // Zulu: Unterschlüssel „zulu-17“ mit dem Wert CurrentVersion.
                    var version = sub;
                    if (!HardwareParse.IsVersion(sub))
                    {
                        using var k = key.OpenSubKey(sub);
                        version = k?.GetValue("CurrentVersion")?.ToString() ?? "";
                    }
                    found.Add((label + (view == RegistryView.Registry32 ? " (32 Bit)" : ""), version));
                }
            }
        }
        return HardwareParse.JavaVersions(found);
    }

    private static List<string>? WindowsFeatures() =>
        Query("SELECT Name FROM Win32_OptionalFeature WHERE InstallState = 1")
            .Select(o => HardwareParse.Clean(Wmi.Str(o, "Name"), 120))
            .Where(n => n.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(n => n, StringComparer.OrdinalIgnoreCase).Take(HardwareParse.MaxFeatures).ToList();

    // Get-AppxPackage: ohne Frameworks, Ressourcenpakete und Systembestandteile (SignatureKind System).
    // -AllUsers braucht Administratorrechte; ohne sie nur die Apps des aufrufenden Kontos (Hinweis).
    private const string StoreAppScript = @"
$scope = 'all'
try { $p = Get-AppxPackage -AllUsers -ErrorAction Stop } catch { $scope = 'user'; $p = Get-AppxPackage }
$p | Where-Object { -not $_.IsFramework -and -not $_.IsResourcePackage -and [string]$_.SignatureKind -ne 'System' } | ForEach-Object {
  [pscustomobject]@{ name = [string]$_.Name; version = [string]$_.Version; publisher = [string]$_.Publisher; scope = $scope }
}";

    private static List<StoreAppInfo>? StoreApps(ConcurrentDictionary<string, string> notes)
    {
        var json = PowerShellRunner.Run(StoreAppScript, TimeSpan.FromSeconds(9), out var error);
        if (json is null) throw new InvalidOperationException(error.Length > 0 ? error : "Get-AppxPackage lieferte nichts");
        var raw = new List<StoreAppInfo>();
        var userOnly = false;
        if (json.Value.ValueKind == System.Text.Json.JsonValueKind.Array)
        {
            foreach (var a in json.Value.EnumerateArray())
            {
                raw.Add(new StoreAppInfo { Name = PowerShellRunner.Str(a, "name"), Version = PowerShellRunner.Str(a, "version"), Publisher = PowerShellRunner.Str(a, "publisher") });
                userOnly |= PowerShellRunner.Str(a, "scope") == "user";
            }
        }
        if (userOnly) notes.TryAdd("storeApps", "nur Apps des aufrufenden Kontos (Administratorrechte nötig für alle Benutzer)");
        return HardwareParse.StoreApps(raw);
    }

    // --- Letzte interaktive Anmeldung --------------------------------------------------------------

    private static LastLogonInfo? LastLogon(ConcurrentDictionary<string, string> notes)
    {
        const string xpath = "*[System[(EventID=4624)] and EventData[Data[@Name='LogonType']='2' or Data[@Name='LogonType']='10' or Data[@Name='LogonType']='11']]";
        var query = new EventLogQuery("Security", PathType.LogName, xpath) { ReverseDirection = true };
        using var reader = new EventLogReader(query);
        var watch = Stopwatch.StartNew();
        for (var i = 0; i < 200 && watch.Elapsed < TimeSpan.FromSeconds(6); i++)
        {
            using var record = reader.ReadEvent(TimeSpan.FromSeconds(3));
            if (record is null) break;
            var data = XDocument.Parse(record.ToXml()).Descendants().Where(e => e.Name.LocalName == "Data")
                .GroupBy(e => (string?)e.Attribute("Name") ?? "").ToDictionary(g => g.Key, g => g.First().Value, StringComparer.Ordinal);
            string D(string k) => data.TryGetValue(k, out var v) ? v : "";
            if (!HardwareParse.CountsAsInteractive(D("LogonType"), D("TargetUserSid"), D("TargetUserName"), D("TargetDomainName"))) continue;
            return new LastLogonInfo
            {
                User = HardwareParse.LogonName(D("TargetUserName"), D("TargetDomainName")),
                At = HardwareParse.IsoTime(record.TimeCreated?.ToUniversalTime()) ?? "",
            };
        }
        notes.TryAdd("lastLogon", "keine interaktive Anmeldung im Sicherheitsprotokoll gefunden");
        return null;
    }

    private static int? Dword(string path, string name)
    {
        using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        using var key = hklm.OpenSubKey(path);
        return key?.GetValue(name) switch { int i => i, long l => (int)l, _ => null };
    }
}
