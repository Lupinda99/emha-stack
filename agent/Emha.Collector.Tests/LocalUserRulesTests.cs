using System.Text.Json;
using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

// Agent 2.9, Abgleich Nr. 32: lokale Benutzer. Dieselben Fälle stehen in doku/agent29-localusers.test.js
// (command-state.js) — gleich halten.
public sealed class LocalUserRulesTests
{
    private const string M = "S-1-5-21-1111111111-2222222222-3333333333";

    private static LocalUserRules.Snapshot Snap(string json) => LocalUserRules.Parse(JsonDocument.Parse(json).RootElement);

    // PC01: eingebauter Administrator (gesperrt), Gast, max (aktiv, Admin), anna (aktiv), svc-backup (Dienst),
    // alt (gesperrt, Admin).
    private static readonly string Base = $$"""
    [{ "computer": "PC01",
       "users": [
         { "sid": "{{M}}-500", "name": "Administrator", "fullName": "", "enabled": false, "lastLogon": null, "passwordExpires": null },
         { "sid": "{{M}}-501", "name": "Gast", "enabled": false },
         { "sid": "{{M}}-1001", "name": "max", "fullName": "Max M", "enabled": true, "lastLogon": "2026-12-01T08:00:00.0000000Z" },
         { "sid": "{{M}}-1002", "name": "anna", "enabled": true },
         { "sid": "{{M}}-1003", "name": "svc-backup", "enabled": true },
         { "sid": "{{M}}-1004", "name": "alt", "enabled": false }
       ],
       "groups": [
         { "sid": "S-1-5-32-544", "name": "Administratoren", "members": ["{{M}}-500", "{{M}}-1001", "{{M}}-1004", "S-1-5-21-9-9-9-512"] },
         { "sid": "S-1-5-32-545", "name": "Benutzer", "members": ["{{M}}-1001", "{{M}}-1002"] },
         { "sid": "S-1-5-32-555", "name": "Remotedesktopbenutzer", "members": [] }
       ],
       "services": ["LocalSystem", "NT AUTHORITY\\LocalService", ".\\svc-backup", "FIRMA\\svc-sql", "sql@firma.local"] }]
    """;

    [Theory]
    [InlineData("max", true)]
    [InlineData("Max.Müller", true)]
    [InlineData("a", true)]
    [InlineData("x_y-z", true)]
    [InlineData("abcdefghijklmnopqrst", true)]     // 20
    [InlineData("abcdefghijklmnopqrstu", false)]   // 21
    [InlineData("max.", false)]
    [InlineData(".max", false)]
    [InlineData("max mustermann", false)]
    [InlineData("a/b", false)]
    [InlineData("a\\b", false)]
    [InlineData("a@b", false)]
    [InlineData("", false)]
    public void Names_follow_the_narrow_form(string name, bool ok) => Assert.Equal(ok, LocalUserRules.NameValid(name));

    [Theory]
    [InlineData("S-1-5-21-1-2-3-500", "eingebautes Administratorkonto")]
    [InlineData("S-1-5-21-1-2-3-501", "Gastkonto")]
    [InlineData("S-1-5-21-1-2-3-503", "DefaultAccount")]
    [InlineData("S-1-5-21-1-2-3-504", "WDAGUtilityAccount")]
    [InlineData("S-1-5-21-1-2-3-1001", "")]
    [InlineData("S-1-5-21-1-2-3-5000", "")]
    public void Builtin_accounts_by_rid(string sid, string reason) => Assert.Equal(reason, LocalUserRules.BuiltinReason(sid));

    [Theory]
    [InlineData("S-1-5-21-1-2-3-1001", true)]
    [InlineData("S-1-5-32-544", false)]
    [InlineData("S-1-5-21-1-2-3", false)]
    [InlineData("S-1-5-21-1-2-3-1001;x", false)]
    public void User_sid_form(string sid, bool ok) => Assert.Equal(ok, LocalUserRules.UserSidValid(sid));

    [Theory]
    [InlineData("S-1-5-32-544", true)]
    [InlineData("S-1-5-21-1-2-3-1010", true)]
    [InlineData("S-1-5-32-54", false)]
    [InlineData("S-1-1-0", false)]
    public void Group_sid_form(string sid, bool ok) => Assert.Equal(ok, LocalUserRules.GroupSidValid(sid));

    [Theory]
    [InlineData("1234567", false)]
    [InlineData("12345678", true)]
    [InlineData("Sommer 2026!", true)]
    [InlineData("tab\there1", false)]
    public void Password_form(string pw, bool ok) => Assert.Equal(ok, LocalUserRules.PasswordError(pw).Length == 0);

    [Fact]
    public void Password_limits_and_message_never_contains_the_value()
    {
        Assert.Equal("", LocalUserRules.PasswordError(new string('x', 127)));
        Assert.NotEqual("", LocalUserRules.PasswordError(new string('x', 128)));
        Assert.NotEqual("", LocalUserRules.PasswordError(null));
        Assert.DoesNotContain("Geheim1", LocalUserRules.PasswordError("Geheim1"));
    }

    // Review Agent-Paket B Nr. 1: auch Dienstkonten der Form DOMÄNE\name und name@domäne sind nie Ziel (ein
    // gleichnamiges lokales Konto gilt im Zweifel als geschützt). Systemkonten (LocalSystem, NT AUTHORITY,
    // NT-AUTORITÄT, NT SERVICE) sind keine Konten der SAM und fallen weg.
    [Fact]
    public void Service_accounts_local_and_domain()
    {
        var set = LocalUserRules.ServiceAccounts(new[] { "LocalSystem", ".\\svc1", "PC01\\svc2", "pc01\\svc3", "FIRMA\\svc4", "svc5@firma", "NT AUTHORITY\\NetworkService", "NT-AUTORITÄT\\Netzwerkdienst", "NT SERVICE\\MSSQLSERVER" }, "PC01");
        Assert.Equal(new[] { "svc1", "svc2", "svc3", "svc4", "svc5" }, set.OrderBy(x => x));
    }

    [Fact]
    public void Krbtgt_is_protected() => Assert.Equal("krbtgt-Konto (Kerberos)", LocalUserRules.BuiltinReason("S-1-5-21-1-2-3-502"));

    // Review Agent-Paket B Nr. 1: auf einem Domänencontroller (ProductType LanmanNT) gibt es keine lokale SAM —
    // jede LOCALUSER-Aktion (auch LIST) wird abgelehnt. Unlesbar/leer: im Zweifel ablehnen.
    [Theory]
    [InlineData("LanmanNT", false)]
    [InlineData("lanmannt", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    [InlineData("WinNT", true)]
    [InlineData("ServerNT", true)]
    public void Domain_controller_refused(string? productType, bool allowed) =>
        Assert.Equal(allowed, LocalUserRules.DomainControllerError(productType).Length == 0);

    // Review Agent-Paket B Nr. 2: Namen vom Gerät (umbenannte Konten) nur mit Zeichen, die Windows erlaubt, und
    // ohne Anführungszeichen jeder Art (auch typografische) und Steuerzeichen.
    [Theory]
    [InlineData("max", true)]
    [InlineData("Max Müller", true)]
    [InlineData("a’+(calc)+’", false)]
    [InlineData("a‘b", false)]
    [InlineData("a‚b", false)]
    [InlineData("a‛b", false)]
    [InlineData("a“b", false)]
    [InlineData("a'b", false)]
    [InlineData("a`b", false)]
    [InlineData("a,b", false)]
    [InlineData("a/b", false)]
    [InlineData("", false)]
    public void Device_account_names_only_windows_characters(string name, bool ok) => Assert.Equal(ok, LocalUserRules.DeviceNameSafe(name));

    [Theory]
    [InlineData("", true)]
    [InlineData("Anna Müller-Lüdenscheidt (IT)", true)]
    [InlineData("Anna ’Admin’", false)]
    [InlineData("x“y", false)]
    [InlineData("x\"y", false)]
    [InlineData("x\\y", false)]
    [InlineData("x`y", false)]
    public void Full_name_form(string fullName, bool ok) => Assert.Equal(ok, LocalUserRules.FullNameValid(fullName));

    [Fact]
    public void Parse_reads_users_groups_members_and_protection()
    {
        var s = Snap(Base);
        Assert.Equal("PC01", s.Computer);
        Assert.Equal(6, s.Users.Count);
        Assert.True(s.IsMember("S-1-5-32-544", $"{M}-1001"));
        Assert.Equal(new[] { "S-1-5-32-544", "S-1-5-32-545" }, s.GroupsOf($"{M}-1001"));
        Assert.Equal("Anmeldekonto eines Dienstes", LocalUserRules.ProtectedReason(s, s.UserBySid($"{M}-1003")!));
        Assert.Equal("Gastkonto", LocalUserRules.ProtectedReason(s, s.UserBySid($"{M}-501")!));
        Assert.Equal("", LocalUserRules.ProtectedReason(s, s.UserBySid($"{M}-1002")!));
        // Nur aktive LOKALE Konten zählen als Administrator (das Domänenkonto -512 nicht, alt ist gesperrt).
        Assert.Equal(new[] { "max" }, s.ActiveLocalAdmins().Select(u => u.Name));
        var data = JsonSerializer.Serialize(LocalUserRules.ListData(s));
        Assert.Contains("\"protected\":true", data);
        Assert.Contains("\"admin\":true", data);
    }

    [Fact]
    public void Protected_accounts_are_never_changed()
    {
        var s = Snap(Base);
        foreach (var a in Enum.GetValues<LocalUserRules.Action>())
        {
            Assert.Contains("geschützt", LocalUserRules.ChangeError(s, a, $"{M}-500", "S-1-5-32-555"));
            Assert.Contains("geschützt", LocalUserRules.ChangeError(s, a, $"{M}-501", "S-1-5-32-555"));
            Assert.Contains("geschützt", LocalUserRules.ChangeError(s, a, $"{M}-1003", "S-1-5-32-555"));
        }
    }

    [Fact]
    public void Last_active_admin_cannot_be_disabled_or_removed_from_admins()
    {
        var s = Snap(Base);
        Assert.Contains("letzte aktive", LocalUserRules.ChangeError(s, LocalUserRules.Action.Disable, $"{M}-1001"));
        Assert.Contains("letzte aktive", LocalUserRules.ChangeError(s, LocalUserRules.Action.GroupRemove, $"{M}-1001", "S-1-5-32-544"));
        // Andere Änderungen am letzten Admin gehen.
        Assert.Equal("", LocalUserRules.ChangeError(s, LocalUserRules.Action.Password, $"{M}-1001"));
        Assert.Equal("", LocalUserRules.ChangeError(s, LocalUserRules.Action.GroupRemove, $"{M}-1001", "S-1-5-32-545"));
        // Gesperrter Admin: entsperren geht, sperren/entfernen betrifft keinen aktiven Admin.
        Assert.Equal("", LocalUserRules.ChangeError(s, LocalUserRules.Action.Enable, $"{M}-1004"));
        Assert.Equal("", LocalUserRules.ChangeError(s, LocalUserRules.Action.GroupRemove, $"{M}-1004", "S-1-5-32-544"));
        // Mit einem zweiten aktiven Admin geht es.
        var two = Snap(Base.Replace($"\"{M}-1004\", \"S-1-5", $"\"{M}-1004\", \"{M}-1002\", \"S-1-5"));
        Assert.Equal("", LocalUserRules.ChangeError(two, LocalUserRules.Action.Disable, $"{M}-1001"));
    }

    [Fact]
    public void Group_changes_need_a_known_local_group_and_user()
    {
        var s = Snap(Base);
        Assert.Equal("", LocalUserRules.ChangeError(s, LocalUserRules.Action.GroupAdd, $"{M}-1002", "S-1-5-32-555"));
        Assert.Contains("Keine lokale Gruppe", LocalUserRules.ChangeError(s, LocalUserRules.Action.GroupAdd, $"{M}-1002", "S-1-5-32-578"));
        Assert.Contains("Ungültige Gruppen-SID", LocalUserRules.ChangeError(s, LocalUserRules.Action.GroupAdd, $"{M}-1002", "Administratoren"));
        Assert.Contains("Kein lokales Konto", LocalUserRules.ChangeError(s, LocalUserRules.Action.Password, "S-1-5-21-9-9-9-1001"));
    }

    [Fact]
    public void Create_checks_name_duplicates_password_and_groups()
    {
        var s = Snap(Base);
        Assert.Equal("", LocalUserRules.CreateError(s, "neu", "Sommer2026!", new[] { "S-1-5-32-544" }));
        Assert.Contains("gibt es schon", LocalUserRules.CreateError(s, "MAX", "Sommer2026!", Array.Empty<string>()));
        Assert.Contains("Kennwort", LocalUserRules.CreateError(s, "neu", "kurz", Array.Empty<string>()));
        Assert.Contains("Keine lokale Gruppe", LocalUserRules.CreateError(s, "neu", "Sommer2026!", new[] { "S-1-5-32-578" }));
        Assert.Contains("Anmeldename", LocalUserRules.CreateError(s, "neu.", "Sommer2026!", Array.Empty<string>()));
    }

    [Fact]
    public void Localuser_changes_are_signature_required_listing_is_not()
    {
        foreach (var t in new[] { "LOCALUSER_CREATE", "LOCALUSER_PASSWORD", "LOCALUSER_ENABLE", "LOCALUSER_GROUP" })
            Assert.True(SignaturePolicy.Requires(t, false), t);
        Assert.False(SignaturePolicy.Requires("LOCALUSER_LIST", false));
    }
}
