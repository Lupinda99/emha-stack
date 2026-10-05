using System.Text;
using System.Text.Json;
using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

// Inventar-Tiefe (Agent 2.9): die reine Auswertung aus Core/HardwareParse.cs — WMI-Zeitstempel,
// Speicherriegel, Plattentypen, EDID, USB-Gruppierung, dsregcmd, .NET/Java/Store-Apps, Ereignis 4624.
// Die Windows-Seite (Collectors/HardwareCollector.cs) prüft der Rauchtest auf einem echten Rechner.
public sealed class HardwareParseTests
{
    [Theory]
    [InlineData("20230515000000.000000+000", "2023-05-15T00:00:00Z")]
    [InlineData("20260930123900.500000+120", "2026-09-30T10:39:00Z")]
    [InlineData("20260930103900.000000-060", "2026-09-30T11:39:00Z")]
    [InlineData("20220402000000.******+***", "2022-04-02T00:00:00Z")]
    [InlineData("20220402", "2022-04-02T00:00:00Z")]
    public void Cim_dates_become_utc(string raw, string expected) =>
        Assert.Equal(expected, HardwareParse.IsoTime(HardwareParse.CimDate(raw)));

    [Theory]
    [InlineData("")]
    [InlineData(null)]
    [InlineData("kein Datum")]
    [InlineData("20231345000000.000000+000")]
    [InlineData("19000101000000.000000+000")]
    public void Broken_cim_dates_are_null(string? raw) => Assert.Null(HardwareParse.CimDate(raw));

    [Fact]
    public void Cpu_sums_sockets_and_keeps_the_first_name()
    {
        var cpu = HardwareParse.Cpu(new[]
        {
            new HardwareParse.CpuRow("  Intel(R) Xeon(R) Silver 4210R  ", 10, 20, 2400),
            new HardwareParse.CpuRow("Intel(R) Xeon(R) Silver 4210R", 10, 20, 2400),
        })!;
        Assert.Equal("Intel(R) Xeon(R) Silver 4210R", cpu.Name);
        Assert.Equal(20, cpu.Cores);
        Assert.Equal(40, cpu.LogicalProcessors);
        Assert.Equal(2400, cpu.MaxClockMHz);
        Assert.Equal(2, cpu.Sockets);
        Assert.Null(HardwareParse.Cpu(Array.Empty<HardwareParse.CpuRow>()));
        Assert.Null(HardwareParse.Cpu(new[] { new HardwareParse.CpuRow("x", null, 4, 0) })!.Cores);
    }

    [Fact]
    public void Memory_labels_speed_jedec_and_total()
    {
        var m = HardwareParse.Memory(new[]
        {
            new HardwareParse.SlotRow("BANK 0", "Controller0-ChannelA-DIMM0", 8L << 30, 3200, 2400, "80CE000080CE", "M391A1G43EB1-CRC    "),
            new HardwareParse.SlotRow("", "DIMM A2", 16L << 30, 2666, null, "Kingston", "KF426C16BB/16"),
            new HardwareParse.SlotRow("BANK 2", "", null, null, null, "0x2C00", ""),
        }, 34359738368, 4);
        Assert.Equal("Controller0-ChannelA-DIMM0 (BANK 0)", m.Slots[0].BankLabel);
        Assert.Equal(2400, m.Slots[0].SpeedMHz);   // eingestellter Takt vor Nenntakt
        Assert.Equal("Samsung", m.Slots[0].Manufacturer);
        Assert.Equal("M391A1G43EB1-CRC", m.Slots[0].PartNumber);
        Assert.Equal("DIMM A2", m.Slots[1].BankLabel);
        Assert.Equal(2666, m.Slots[1].SpeedMHz);
        Assert.Equal("BANK 2", m.Slots[2].BankLabel);
        Assert.Equal("Micron", m.Slots[2].Manufacturer);
        Assert.Null(m.Slots[2].CapacityGb);
        Assert.Equal(24, m.TotalGb);
        Assert.Equal(4, m.SlotsTotal);
        // Ohne Riegel-Angaben: Gesamtspeicher aus Win32_ComputerSystem
        Assert.Equal(32, HardwareParse.Memory(Array.Empty<HardwareParse.SlotRow>(), 34359738368, null).TotalGb);
    }

    [Theory]
    [InlineData(4L, 17L, "NVMe")]
    [InlineData(0L, 17L, "NVMe")]
    [InlineData(4L, 11L, "SSD")]
    [InlineData(3L, 11L, "HDD")]
    [InlineData(5L, 18L, "SCM")]
    [InlineData(0L, 11L, "")]
    [InlineData(null, null, "")]
    public void Media_type_follows_spec(long? media, long? bus, string expected) => Assert.Equal(expected, HardwareParse.MediaTypeName(media, bus));

    [Fact]
    public void Bus_types_have_names()
    {
        Assert.Equal("NVMe", HardwareParse.BusTypeName(17));
        Assert.Equal("SATA", HardwareParse.BusTypeName(11));
        Assert.Equal("USB", HardwareParse.BusTypeName(7));
        Assert.Equal("RAID", HardwareParse.BusTypeName(8));
        Assert.Equal("", HardwareParse.BusTypeName(99));
    }

    [Theory]
    [InlineData("50-EB-F6-94-CB-F2", "50:EB:F6:94:CB:F2")]
    [InlineData("50ebf694cbf2", "50:EB:F6:94:CB:F2")]
    [InlineData("50:eb:f6:94:cb:f2", "50:EB:F6:94:CB:F2")]
    [InlineData("000000000000", "")]
    [InlineData("50EBF694", "")]
    [InlineData(null, "")]
    public void Mac_is_normalized(string? raw, string expected) => Assert.Equal(expected, HardwareParse.Mac(raw));

    [Fact]
    public void Firmware_and_secure_boot()
    {
        Assert.Equal("3.3", HardwareParse.SmbiosVersion(3, 3));
        Assert.Equal("", HardwareParse.SmbiosVersion(null, 3));
        Assert.Equal("UEFI", HardwareParse.FirmwareTypeName(2));
        Assert.Equal("BIOS", HardwareParse.FirmwareTypeName(1));
        Assert.Equal("", HardwareParse.FirmwareTypeName(null));
        Assert.True(HardwareParse.SecureBoot("UEFI", 1));
        Assert.False(HardwareParse.SecureBoot("UEFI", 0));
        Assert.Null(HardwareParse.SecureBoot("UEFI", null));
        Assert.Null(HardwareParse.SecureBoot("BIOS", 1));   // BIOS-Start: kein Secure Boot möglich → unbekannt, nicht „aus“
        Assert.True(HardwareParse.SecureBoot("", 1));
    }

    [Fact]
    public void Tpm_version_readiness_and_device_name()
    {
        Assert.Equal("2.0", HardwareParse.TpmVersion("2.0, 0, 1.59"));
        Assert.Equal("1.2", HardwareParse.TpmVersion("1.2, 2, 3"));
        Assert.Equal("2.0", HardwareParse.TpmVersion("Trusted Platform Module 2.0"));
        Assert.Equal("", HardwareParse.TpmVersion("Trusted Platform Module"));
        Assert.True(HardwareParse.TpmReady(true, true, true));
        Assert.True(HardwareParse.TpmReady(true, true, null));
        Assert.False(HardwareParse.TpmReady(true, false, true));
        Assert.False(HardwareParse.TpmReady(true, true, false));
        Assert.Null(HardwareParse.TpmReady(null, true, true));
        Assert.True(HardwareParse.LooksLikeTpm("Trusted Platform Module 2.0"));
        Assert.True(HardwareParse.LooksLikeTpm("AMD fTPM"[..3] + " TPM 2.0"));
        Assert.False(HardwareParse.LooksLikeTpm("Microsoft Pluton"));
    }

    [Theory]
    [InlineData(50000L, 42500L, 85)]
    [InlineData(50000L, 52000L, 100)]
    [InlineData(50000L, 0L, 0)]
    [InlineData(0L, 42500L, null)]
    [InlineData(null, 42500L, null)]
    [InlineData(50000L, null, null)]
    public void Battery_health_in_percent(long? design, long? full, int? expected) => Assert.Equal(expected, HardwareParse.BatteryHealth(design, full));

    [Fact]
    public void Wmi_monitor_chars_and_size()
    {
        Assert.Equal("PLE2483H", HardwareParse.WmiChars(new ushort[] { 80, 76, 69, 50, 52, 56, 51, 72, 0, 0, 0, 0 }));
        Assert.Equal("", HardwareParse.WmiChars(null));
        Assert.Equal("", HardwareParse.WmiChars("kein Feld"));
        Assert.Equal(24.0, HardwareParse.DiagonalInches(53, 30));
        Assert.Null(HardwareParse.DiagonalInches(0, 30));
        Assert.Null(HardwareParse.DiagonalInches(900, 30));
        Assert.Equal("Iiyama", HardwareParse.VendorName("IVM"));
        Assert.Equal("XYZ", HardwareParse.VendorName("XYZ"));
        Assert.Equal(2013, HardwareParse.ManufactureYear(2013));
        Assert.Null(HardwareParse.ManufactureYear(255));
    }

    // Eine synthetische EDID 1.4: Dell, Name „DELL U2720Q“, Seriennummer als Text, Baujahr 2020, 60 × 34 cm.
    private static byte[] Edid(bool textSerial = true)
    {
        var e = new byte[128];
        new byte[] { 0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00 }.CopyTo(e, 0);
        e[8] = 0x10; e[9] = 0xAC;                 // D-E-L
        e[10] = 0xF1; e[11] = 0xA0;               // Produkt 0xA0F1
        BitConverter.GetBytes(4242u).CopyTo(e, 12);
        e[16] = 10; e[17] = 30;                   // Woche 10, 1990 + 30
        e[21] = 60; e[22] = 34;
        e[54] = 0x01; e[55] = 0x1D;               // erster Deskriptor: Zeitangabe
        void Descriptor(int at, byte tag, string text)
        {
            e[at + 3] = tag;
            var bytes = Encoding.ASCII.GetBytes(text + "\n").Concat(Enumerable.Repeat((byte)0x20, 13)).Take(13).ToArray();
            bytes.CopyTo(e, at + 5);
        }
        Descriptor(72, 0xFC, "DELL U2720Q");
        if (textSerial) Descriptor(90, 0xFF, "ABC1234");
        e[108 + 3] = 0xFD;
        return e;
    }

    [Fact]
    public void Edid_is_decoded()
    {
        var m = HardwareParse.DecodeEdid(Edid())!;
        Assert.Equal("Dell", m.Manufacturer);
        Assert.Equal("DELL U2720Q", m.Model);
        Assert.Equal("ABC1234", m.Serial);
        Assert.Equal(2020, m.YearOfManufacture);
        Assert.Equal(27.2, m.SizeInches);
        // Ohne Text-Seriennummer: die Zahl aus Byte 12–15
        Assert.Equal("4242", HardwareParse.DecodeEdid(Edid(textSerial: false))!.Serial);
    }

    [Fact]
    public void Broken_edid_is_null()
    {
        Assert.Null(HardwareParse.DecodeEdid(null));
        Assert.Null(HardwareParse.DecodeEdid(new byte[64]));
        var e = Edid();
        e[1] = 0x00;
        Assert.Null(HardwareParse.DecodeEdid(e));
    }

    [Fact]
    public void Usb_devices_are_grouped_by_vid_pid_with_the_best_name_and_class()
    {
        var list = HardwareParse.UsbDevices(new[]
        {
            new HardwareParse.PnpRow("USB-Eingabegerät", "USB\\VID_046A&PID_B090&MI_01\\6&ABC", "HIDClass", "HidUsb"),
            new HardwareParse.PnpRow("USB-Verbundgerät", "USB\\VID_046A&PID_B090\\5&153678", "USB", "usbccgp"),
            new HardwareParse.PnpRow("USB-Root-Hub (USB 3.0)", "USB\\ROOT_HUB30\\4&1C1E67E3&0&0", "USB", "USBHUB3"),
            new HardwareParse.PnpRow("USB-Massenspeichergerät", "USB\\VID_0781&PID_5581\\4C530001", "USB", "USBSTOR"),
            new HardwareParse.PnpRow("Generic USB Hub", "USB\\VID_05E3&PID_0610\\5&1", "USB", "USBHUB3"),
            new HardwareParse.PnpRow("Jabra Evolve 65", "USB\\VID_0B0E&PID_030C&MI_00\\6&1", "MEDIA", "usbaudio"),
            new HardwareParse.PnpRow("HP LaserJet", "USB\\VID_03F0&PID_2B17&MI_00\\7&1", "Printer", "usbprint"),
            new HardwareParse.PnpRow("Intel(R) Wireless Bluetooth(R)", "USB\\VID_8087&PID_0026\\5&2", "Bluetooth", "BTHUSB"),
        });
        Assert.Equal(6, list.Count);                    // Root-Hub hat keine VID/PID, 046A doppelt
        Assert.Equal(new[] { "storage", "printer", "audio", "hid", "hub", "other" }, list.Select(u => u.Class).Distinct().ToArray());
        var hid = list.Single(u => u.VendorId == "046A");
        Assert.Equal("hid", hid.Class);
        Assert.Equal("USB-Eingabegerät", hid.Name);   // kein „Verbundgerät“
        Assert.Equal("B090", hid.ProductId);
        Assert.Equal("Generic USB Hub", list.Single(u => u.Class == "hub").Name);
    }

    [Theory]
    [InlineData("USBSTOR", "USB", "", "storage")]
    [InlineData("UASPStor", "SCSIAdapter", "", "storage")]
    [InlineData("usbprint", "", "", "printer")]
    [InlineData("usbaudio2", "MEDIA", "", "audio")]
    [InlineData("HidUsb", "HIDClass", "", "hid")]
    [InlineData("", "Keyboard", "", "hid")]
    [InlineData("USBHUB3", "USB", "", "hub")]
    [InlineData("", "USB", "USB-Hub (allgemein)", "hub")]
    [InlineData("usbvideo", "Camera", "", "other")]
    [InlineData(null, null, null, "other")]
    public void Usb_class_from_service(string? service, string? cls, string? name, string expected) =>
        Assert.Equal(expected, HardwareParse.UsbClass(service, cls, name));

    private const string DsregAzure = @"
+----------------------------------------------------------------------+
| Device State                                                         |
+----------------------------------------------------------------------+

             AzureAdJoined : YES
          EnterpriseJoined : NO
              DomainJoined : NO
               Device Name : PC-01

+----------------------------------------------------------------------+
| Device Details                                                       |
+----------------------------------------------------------------------+

                  DeviceId : 0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0
                Thumbprint : ABCDEF
                TenantName : Müller & Söhne GmbH
                  TenantId : 11111111-2222-3333-4444-555555555555

+----------------------------------------------------------------------+
| User State                                                           |
+----------------------------------------------------------------------+

                    NgcSet : NO
           WorkplaceJoined : NO
";

    [Fact]
    public void Dsregcmd_entra_joined()
    {
        var e = HardwareParse.Dsregcmd(DsregAzure)!;
        Assert.Equal("azureAd", e.Joined);
        Assert.Equal("11111111-2222-3333-4444-555555555555", e.TenantId);
        Assert.Equal("Müller & Söhne GmbH", e.TenantName);
        Assert.Equal("0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0", e.DeviceId);
    }

    [Fact]
    public void Dsregcmd_hybrid_workplace_none_and_garbage()
    {
        Assert.Equal("hybrid", HardwareParse.Dsregcmd(DsregAzure.Replace("DomainJoined : NO", "DomainJoined : YES"))!.Joined);
        var workplace = HardwareParse.Dsregcmd(DsregAzure.Replace("AzureAdJoined : YES", "AzureAdJoined : NO").Replace("WorkplaceJoined : NO", "WorkplaceJoined : YES"))!;
        Assert.Equal("workplace", workplace.Joined);
        var none = HardwareParse.Dsregcmd("        AzureAdJoined : NO\r\n         DomainJoined : YES\r\n             TenantId : 11111111-2222-3333-4444-555555555555\r\n")!;
        Assert.Equal("none", none.Joined);
        Assert.Null(none.TenantId);                       // ohne Beitritt keine Mandantenangaben
        Assert.Null(HardwareParse.Dsregcmd(""));
        Assert.Null(HardwareParse.Dsregcmd("Der Befehl ist entweder falsch geschrieben oder\nkonnte nicht gefunden werden."));
        Assert.Null(HardwareParse.Dsregcmd(DsregAzure.Replace("11111111-2222-3333-4444-555555555555", "kein-guid"))!.TenantId);
    }

    [Theory]
    [InlineData(533325L, "4.8.1")]
    [InlineData(528372L, "4.8")]
    [InlineData(461814L, "4.7.2")]
    [InlineData(394802L, "4.6.2")]
    [InlineData(378389L, "4.5")]
    [InlineData(1000L, "")]
    [InlineData(null, "")]
    public void Net_framework_release(long? release, string expected) => Assert.Equal(expected, HardwareParse.NetFrameworkVersion(release));

    [Fact]
    public void Java_keeps_the_most_precise_versions()
    {
        var list = HardwareParse.JavaVersions(new[]
        {
            ("JRE", "1.8"), ("JRE", "1.8.0_401"), ("JDK", "21"), ("JDK", "21.0.2"), ("Temurin JRE", "17.0.10.7"), ("Zulu", ""), ("JRE", "CurrentVersion"),
        });
        Assert.Equal(new[] { "JDK 21.0.2", "JRE 1.8.0_401", "Temurin JRE 17.0.10.7" }, list);
    }

    [Theory]
    [InlineData("CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US", "Microsoft Corporation")]
    [InlineData("CN=\"Adobe Inc., San Jose\", O=Adobe Inc.", "Adobe Inc., San Jose")]
    [InlineData("O=Nur Organisation", "O=Nur Organisation")]
    [InlineData("", "")]
    public void Store_app_publisher(string dn, string expected) => Assert.Equal(expected, HardwareParse.PublisherName(dn));

    [Fact]
    public void Store_apps_keep_the_highest_version_per_name()
    {
        var apps = HardwareParse.StoreApps(new[]
        {
            new StoreAppInfo { Name = "Microsoft.WindowsCalculator", Version = "11.2405.2.0", Publisher = "CN=Microsoft Corporation, O=Microsoft" },
            new StoreAppInfo { Name = "Microsoft.WindowsCalculator", Version = "11.2502.2.0", Publisher = "CN=Microsoft Corporation, O=Microsoft" },
            new StoreAppInfo { Name = "microsoft.windowscalculator", Version = "11.10.0.0", Publisher = "CN=Microsoft Corporation" },
            new StoreAppInfo { Name = "AdobeAcrobatReaderCoreApp", Version = "26.0.0.1", Publisher = "CN=Adobe" },
            new StoreAppInfo { Name = "  ", Version = "1.0", Publisher = "" },
        });
        Assert.Equal(2, apps.Count);
        Assert.Equal("AdobeAcrobatReaderCoreApp", apps[0].Name);
        Assert.Equal("11.2502.2.0", apps[1].Version);
        Assert.Equal("Microsoft Corporation", apps[1].Publisher);
    }

    [Theory]
    [InlineData("2", "S-1-5-21-1-2-3-1001", "anna", "FIRMA", true)]
    [InlineData("10", "S-1-12-1-1", "anna@firma.de", "AzureAD", true)]
    [InlineData("11", "S-1-5-21-1-2-3-1001", "anna", "FIRMA", true)]
    [InlineData("5", "S-1-5-18", "SYSTEM", "NT AUTHORITY", false)]
    [InlineData("3", "S-1-5-21-1-2-3-1001", "anna", "FIRMA", false)]
    [InlineData("2", "S-1-5-90-0-1", "DWM-1", "Window Manager", false)]
    [InlineData("2", "S-1-5-96-0-1", "UMFD-0", "Font Driver Host", false)]
    [InlineData("2", "S-1-5-18", "PC01$", "FIRMA", false)]
    [InlineData("2", "S-1-5-21-1", "-", "-", false)]
    public void Interactive_logons_only(string type, string sid, string user, string domain, bool expected) =>
        Assert.Equal(expected, HardwareParse.CountsAsInteractive(type, sid, user, domain));

    [Fact]
    public void Logon_name_and_clean_text()
    {
        Assert.Equal("FIRMA\\anna", HardwareParse.LogonName("anna", "FIRMA"));
        Assert.Equal("anna", HardwareParse.LogonName("anna", ""));
        Assert.Equal("a b", HardwareParse.Clean("  a\r\n\t b\0 "));
        Assert.Equal("abc", HardwareParse.Clean("abcdef", 3));
        Assert.Equal("", HardwareParse.Clean(null));
    }

    [Fact]
    public void Versions_compare_numerically()
    {
        Assert.True(HardwareParse.CompareVersion("11.10.0.0", "11.9.0.0") > 0);
        Assert.Equal(0, HardwareParse.CompareVersion("1.0", "1.0.0"));
        Assert.True(HardwareParse.IsVersion("8.0.31"));
        Assert.True(HardwareParse.IsVersion("1.8.0_401"));
        Assert.False(HardwareParse.IsVersion("zulu-17"));
        Assert.False(HardwareParse.IsVersion("21"));
    }

    // Die JSON-Form ist der Vertrag mit doku/lib/hardware-inventory.js: camelCase, secureBoot ausdrücklich
    // null (unbekannt) statt weggelassen, notes als Objekt.
    [Fact]
    public void Json_shape_matches_the_server_contract()
    {
        var hw = new HardwareInfo
        {
            Cpu = new CpuInfo { Name = "x", Cores = 4, LogicalProcessors = 8, MaxClockMHz = 3000, Sockets = 1 },
            Tpm = new TpmInfo { Present = true, Version = "2.0" },
            Notes = { ["tpm"] = "Bereitschaft: kein Zugriff (Administratorrechte nötig)" },
            CollectedAt = "2026-10-05T08:00:00.000Z",
        };
        var json = JsonSerializer.Serialize(hw);
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        Assert.Equal(JsonValueKind.Null, root.GetProperty("secureBoot").ValueKind);
        Assert.Equal(JsonValueKind.Null, root.GetProperty("tpm").GetProperty("ready").ValueKind);
        Assert.Equal(8, root.GetProperty("cpu").GetProperty("logicalProcessors").GetInt32());
        Assert.Equal(3000, root.GetProperty("cpu").GetProperty("maxClockMHz").GetInt32());
        Assert.Equal(JsonValueKind.Object, root.GetProperty("notes").ValueKind);
        foreach (var key in new[] { "cpu", "memory", "disks", "nics", "bios", "tpm", "secureBoot", "battery", "monitors", "usb", "entra", "os", "lastLogon", "notes", "collectedAt" })
            Assert.True(root.TryGetProperty(key, out _), key);
    }
}
