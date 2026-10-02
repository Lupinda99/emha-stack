using System.Text.Json;
using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

public sealed class SecurityParseTests
{
    // Rohwerte, wie System.Management sie liefert: EnableSMB1Protocol/IsTamperProtected als bool,
    // MSFT_NetFirewallProfile.Enabled als GpoBoolean-Zahl (UInt16: 0 False, 1 True, 2 NotConfigured).
    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    [InlineData((ushort)1, true)]
    [InlineData((ushort)0, false)]
    [InlineData((ushort)2, null)]       // NotConfigured
    [InlineData(1, true)]
    [InlineData("True", true)]
    [InlineData(" false ", false)]
    [InlineData("NotConfigured", null)]
    [InlineData("", null)]
    [InlineData(null, null)]
    [InlineData(3.0, null)]
    public void Wmi_values(object? raw, bool? expected) => Assert.Equal(expected, SecurityParse.Bool(raw));

    [Fact]
    public void Firewall_profiles_from_the_active_store()
    {
        // Windows 11, Arbeitsplatz: alle drei an, Öffentlich per Gruppenrichtlinie aus.
        var fw = SecurityParse.Firewall(new (string?, object?)[] { ("Domain", (ushort)1), ("Private", (ushort)1), ("Public", (ushort)0) });
        Assert.True(fw!.Domain);
        Assert.True(fw.Private);
        Assert.False(fw.Public);

        var partial = SecurityParse.Firewall(new (string?, object?)[] { ("public", (ushort)2), ("Unbekannt", (ushort)1) });
        Assert.Null(partial!.Domain);
        Assert.Null(partial.Public);   // NotConfigured bleibt unbekannt
        Assert.Null(SecurityParse.Firewall(Array.Empty<(string?, object?)>()));
        Assert.Null(SecurityParse.Firewall(new (string?, object?)[] { (null, (ushort)1) }));
    }

    [Theory]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(null, null)]
    [InlineData(7, null)]
    public void Smb1_registry_fallback(int? value, bool? expected) => Assert.Equal(expected, SecurityParse.Smb1FromRegistry(value));

    [Theory]
    [InlineData(null, 0, true)]
    [InlineData(null, 1, false)]
    [InlineData(1, 0, false)]      // Gruppenrichtlinie verbietet, lokal erlaubt → verboten
    [InlineData(0, 1, true)]       // Gruppenrichtlinie erlaubt
    [InlineData(null, null, null)]
    [InlineData(null, 5, null)]
    public void Rdp(int? policy, int? local, bool? expected) => Assert.Equal(expected, SecurityParse.RdpEnabled(policy, local));

    [Theory]
    [InlineData(null, 1, true)]
    [InlineData(null, 0, false)]
    [InlineData(0, 1, false)]
    [InlineData(1, 0, true)]
    [InlineData(null, null, null)]
    public void Nla(int? policy, int? local, bool? expected) => Assert.Equal(expected, SecurityParse.RdpNla(policy, local));

    [Fact]
    public void Screen_lock()
    {
        SecurityParse.ScreenSaverPolicy U(string? active, string? secure, string? secs) => new(active, secure, secs);
        Assert.Null(SecurityParse.ScreenLockMinutes(null, Array.Empty<SecurityParse.ScreenSaverPolicy>()));
        Assert.Equal(15, SecurityParse.ScreenLockMinutes(900, Array.Empty<SecurityParse.ScreenSaverPolicy>()));
        Assert.Equal(2, SecurityParse.ScreenLockMinutes(61, Array.Empty<SecurityParse.ScreenSaverPolicy>()));   // aufgerundet
        Assert.Equal(10, SecurityParse.ScreenLockMinutes(null, new[] { U("1", "1", "600") }));
        Assert.Null(SecurityParse.ScreenLockMinutes(null, new[] { U("1", "0", "600") }));                    // ohne Kennwort keine Sperre
        Assert.Equal(5, SecurityParse.ScreenLockMinutes(900, new[] { U("1", "1", "300") }));                  // was zuerst greift
        Assert.Equal(15, SecurityParse.ScreenLockMinutes(900, new[] { U(null, null, null) }));                // Maschinenvorgabe gilt für alle
        Assert.Null(SecurityParse.ScreenLockMinutes(null, new[] { U("1", "1", "300"), U(null, null, null) })); // ein Benutzer ohne Sperre
        Assert.Equal(20, SecurityParse.ScreenLockMinutes(null, new[] { U("1", "1", "300"), U("1", "1", "1200") })); // der schlechteste zählt
        Assert.Null(SecurityParse.ScreenLockMinutes(0, Array.Empty<SecurityParse.ScreenSaverPolicy>()));
        Assert.Null(SecurityParse.ScreenLockMinutes(null, new[] { U("1", "1", "abc") }));
    }

    [Fact]
    public void Admin_names()
    {
        Assert.Equal("Administrator", SecurityParse.AdminName("PC-0815\\Administrator", "S-1-5-21-1-2-3-500", "pc-0815"));
        Assert.Equal("MUSTER\\Domänen-Admins", SecurityParse.AdminName("MUSTER\\Domänen-Admins", "S-1-5-21-9-8-7-512", "PC-0815"));
        Assert.Equal("AzureAD\\MaxMuster", SecurityParse.AdminName("AzureAD\\MaxMuster", "S-1-12-1-1-2-3-4", "PC-0815"));
        Assert.Equal("S-1-5-21-1-2-3-1107", SecurityParse.AdminName("", "S-1-5-21-1-2-3-1107", "PC-0815"));   // gelöschtes Konto
        Assert.Equal("S-1-5-21-1-2-3-1108", SecurityParse.AdminName("S-1-5-21-1-2-3-1108", "S-1-5-21-1-2-3-1108", "PC-0815"));
        Assert.Equal(new[] { "Administrator", "emha-admin", "MUSTER\\Domänen-Admins" },
            SecurityParse.NormalizeAdmins(new[] { "MUSTER\\Domänen-Admins", "emha-admin", "Administrator", "administrator", " ", "" }));
    }

    [Fact]
    public void Security_block_serializes_with_the_agreed_field_names()
    {
        var info = new SecurityInfo
        {
            LocalAdmins = new() { "Administrator" },
            RdpEnabled = false,
            RdpNla = true,
            Smb1Enabled = false,
            DefenderTamperProtection = null,
            FirewallProfiles = new FirewallProfiles { Domain = true, Private = true, Public = true },
            ScreenLockMinutes = null,
            CollectedAt = "2026-10-02T03:12:00.000Z",
        };
        var json = JsonSerializer.Serialize(info);
        Assert.Equal(
            "{\"local_admins\":[\"Administrator\"],\"rdp_enabled\":false,\"rdp_nla\":true,\"smb1_enabled\":false,\"defender_tamper_protection\":null," +
            "\"firewall_profiles\":{\"domain\":true,\"private\":true,\"public\":true},\"screen_lock_minutes\":null,\"collected_at\":\"2026-10-02T03:12:00.000Z\"}",
            json);
    }
}
