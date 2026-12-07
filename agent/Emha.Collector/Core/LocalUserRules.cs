using System.Text.Json;
using System.Text.RegularExpressions;

namespace Emha.Collector.Core;

// Lokale Benutzer (Agent 2.9, Abgleich Nr. 32): Regeln plattformneutral und ohne Seiteneffekte — damit sie
// im Linux-Testcontainer (build.sh, Schritt 0) geprüft werden können. Dieselben Regeln prüft doku
// (rmm/command-state.js: LOCAL_USER_*, localUserProtection, localPasswordError); die Testfälle in
// LocalUserRulesTests.cs und doku/agent29-localusers.test.js gleich halten.
//
//   Snapshot       Zustand des Geräts (PowerShell-Ausgabe von LocalUserTools.Load): Benutzer, Gruppen mit
//                  Mitglieds-SIDs, Anmeldekonten der Dienste
//   ChangeError    darf diese Änderung sein? Geschützte Konten (eingebaute nach RID, Dienstkonten) nie,
//                  das letzte aktive lokale Administratorkonto nie sperren oder aus „Administratoren“ nehmen
internal static class LocalUserRules
{
    public const string AdminsGroupSid = "S-1-5-32-544";
    public const int PasswordMin = 8;
    public const int PasswordMax = 127;

    private static readonly Regex UserSidRe = new(@"^S-1-5-21-\d{1,10}-\d{1,10}-\d{1,10}-\d{1,10}$", RegexOptions.CultureInvariant);
    private static readonly Regex GroupSidRe = new(@"^S-1-5-(?:32-\d{3}|21-\d{1,10}-\d{1,10}-\d{1,10}-\d{1,10})$", RegexOptions.CultureInvariant);
    private static readonly Regex NameRe = new(@"^[A-Za-z0-9ÄÖÜäöüß](?:[A-Za-z0-9ÄÖÜäöüß._-]{0,18}[A-Za-z0-9ÄÖÜäöüß_-])?$", RegexOptions.CultureInvariant);

    public static bool UserSidValid(string? sid) => sid is not null && UserSidRe.IsMatch(sid);
    public static bool GroupSidValid(string? sid) => sid is not null && GroupSidRe.IsMatch(sid);
    public static bool NameValid(string? name) => name is not null && NameRe.IsMatch(name);

    // Eingebaute Konten nach RID: gelten auch umbenannt. "" = nicht eingebaut.
    public static string BuiltinReason(string? sid)
    {
        var m = Regex.Match(sid ?? "", @"-(\d+)$");
        if (!m.Success) return "";
        return m.Groups[1].Value switch
        {
            "500" => "eingebautes Administratorkonto",
            "501" => "Gastkonto",
            "502" => "krbtgt-Konto (Kerberos)",   // Review Agent-Paket B Nr. 1
            "503" => "DefaultAccount",
            "504" => "WDAGUtilityAccount",
            _ => "",
        };
    }

    // Kennwort: nur die Form; die Kennwortrichtlinie prüft Windows. Die Meldung nennt den Wert nie.
    public static string PasswordError(string? pw)
    {
        if (pw is null || pw.Length < PasswordMin || pw.Length > PasswordMax || pw.Any(c => c < 0x20 || c == 0x7f))
            return $"Kennwort: {PasswordMin} bis {PasswordMax} Zeichen, keine Steuerzeichen";
        return "";
    }

    // Anmeldekonten der Dienste (Win32_Service.StartName) → Kontonamen, die nie Ziel sind.
    // ".\name", "RECHNER\name", "DOMÄNE\name" und "name@domäne" zählen (Review Agent-Paket B Nr. 1: auch
    // Domänen-Dienstkonten — ein gleichnamiges lokales Konto gilt im Zweifel als geschützt). LocalSystem und
    // die Systemkonten (NT AUTHORITY / NT-AUTORITÄT / NT SERVICE) stehen nicht in der SAM und fallen weg.
    // `computer` bleibt Teil der Signatur (Aufrufer, Tests), wird aber nicht mehr gebraucht.
    private static readonly string[] SystemPrefixes = { "NT AUTHORITY", "NT-AUTORITÄT", "NT SERVICE", "NT-DIENST" };

    public static HashSet<string> ServiceAccounts(IEnumerable<string> startNames, string computer)
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var raw in startNames)
        {
            var s = (raw ?? "").Trim();
            if (s.Length == 0) continue;
            var at = s.IndexOf('@');
            if (at > 0) { set.Add(s[..at]); continue; }
            var slash = s.IndexOf('\\');
            if (slash < 0) continue;
            var prefix = s[..slash];
            if (SystemPrefixes.Any(p => string.Equals(prefix, p, StringComparison.OrdinalIgnoreCase))) continue;
            var name = s[(slash + 1)..];
            if (name.Length > 0) set.Add(name);
        }
        return set;
    }

    // Domänencontroller (Review Agent-Paket B Nr. 1): dort gibt es keine lokale SAM — NetUserAdd legte ein
    // DOMÄNENkonto an, S-1-5-32-544 wäre Admin auf allen DCs. ProductType aus
    // HKLM\SYSTEM\CurrentControlSet\Control\ProductOptions: LanmanNT = DC. Leer/unlesbar: im Zweifel ablehnen.
    // "" = erlaubt.
    public static string DomainControllerError(string? productType)
    {
        var t = (productType ?? "").Trim();
        if (string.Equals(t, "WinNT", StringComparison.OrdinalIgnoreCase) || string.Equals(t, "ServerNT", StringComparison.OrdinalIgnoreCase)) return "";
        return t.Length == 0
            ? "Gerätetyp nicht lesbar — lokale Konten werden im Zweifel nicht geändert"
            : "Domänencontroller: hier gibt es keine lokalen Konten — Änderungen träfen Domänenkonten";
    }

    // Zeichen, die nie in einem Kontonamen oder vollen Namen stehen dürfen: was Windows verbietet
    // (" / \ [ ] : ; | = , + * ? < >), Anführungszeichen jeder Art (auch typografische U+2018–U+201F, die
    // PowerShell als Anführungszeichen liest — Review Agent-Paket B Nr. 2), Backtick und Steuerzeichen.
    private static bool QuoteOrControl(char c) => c < 0x20 || c == 0x7f || c is '\'' or '"' or '`' || (c >= '‘' && c <= '‟');

    // Name eines Kontos, wie ihn das Gerät meldet (umbenannte Konten): nur so verwenden, wenn er sauber ist.
    public static bool DeviceNameSafe(string? name) =>
        !string.IsNullOrEmpty(name) && name.Length <= 104 && !name.Any(c => QuoteOrControl(c) || "/\\[]:;|=,+*?<>@".Contains(c));

    public static bool FullNameValid(string? fullName) =>
        fullName is not null && fullName.Length <= 100 && !fullName.Any(c => c != '\'' && QuoteOrControl(c) || c == '\\');

    public sealed record User(string Sid, string Name, string FullName, bool Enabled, string? LastLogon, string? PasswordExpires);
    public sealed record Group(string Sid, string Name, IReadOnlyList<string> Members);
    public sealed record Snapshot(string Computer, IReadOnlyList<User> Users, IReadOnlyList<Group> Groups, HashSet<string> ServiceAccounts)
    {
        public User? UserBySid(string sid) => Users.FirstOrDefault(u => string.Equals(u.Sid, sid, StringComparison.OrdinalIgnoreCase));
        public Group? GroupBySid(string sid) => Groups.FirstOrDefault(g => string.Equals(g.Sid, sid, StringComparison.OrdinalIgnoreCase));
        public bool IsMember(string groupSid, string userSid) =>
            GroupBySid(groupSid)?.Members.Any(m => string.Equals(m, userSid, StringComparison.OrdinalIgnoreCase)) == true;
        public IEnumerable<string> GroupsOf(string userSid) =>
            Groups.Where(g => g.Members.Any(m => string.Equals(m, userSid, StringComparison.OrdinalIgnoreCase))).Select(g => g.Sid);
        // Aktive lokale Konten in „Administratoren“. Domänenkonten zählen bewusst nicht: ob sie aktiv sind und
        // sich anmelden können, weiß das Gerät nicht sicher.
        public List<User> ActiveLocalAdmins() => Users.Where(u => u.Enabled && IsMember(AdminsGroupSid, u.Sid)).ToList();
    }

    // Warum ein Konto nicht geändert werden darf ("" = darf).
    public static string ProtectedReason(Snapshot s, User u)
    {
        var builtin = BuiltinReason(u.Sid);
        if (builtin.Length > 0) return builtin;
        if (s.ServiceAccounts.Contains(u.Name)) return "Anmeldekonto eines Dienstes";
        return "";
    }

    public enum Action { Password, Enable, Disable, GroupAdd, GroupRemove }

    // "" = erlaubt, sonst der Grund (ohne Kennwort, ohne Geheimes).
    public static string ChangeError(Snapshot s, Action action, string userSid, string groupSid = "")
    {
        if (!UserSidValid(userSid)) return "Ungültige Benutzer-SID";
        var u = s.UserBySid(userSid);
        if (u is null) return "Kein lokales Konto mit dieser SID auf diesem Gerät";
        var why = ProtectedReason(s, u);
        if (why.Length > 0) return $"„{u.Name}“ ist geschützt ({why}) und wird hier nicht geändert";
        if (action is Action.GroupAdd or Action.GroupRemove)
        {
            if (!GroupSidValid(groupSid)) return "Ungültige Gruppen-SID";
            if (s.GroupBySid(groupSid) is null) return "Keine lokale Gruppe mit dieser SID auf diesem Gerät";
        }
        var losesAdmin = action == Action.Disable || (action == Action.GroupRemove && string.Equals(groupSid, AdminsGroupSid, StringComparison.OrdinalIgnoreCase));
        if (losesAdmin && u.Enabled && s.IsMember(AdminsGroupSid, u.Sid) && s.ActiveLocalAdmins().Count <= 1)
            return $"„{u.Name}“ ist das letzte aktive lokale Administratorkonto — erst ein anderes anlegen oder entsperren";
        return "";
    }

    // Anlegen: Name, Kennwort-Form, Gruppen (müssen auf dem Gerät existieren). "" = erlaubt.
    public static string CreateError(Snapshot s, string name, string password, IReadOnlyList<string> groups)
    {
        if (!NameValid(name)) return "Ungültiger Anmeldename";
        if (s.Users.Any(u => string.Equals(u.Name, name, StringComparison.OrdinalIgnoreCase))) return $"Ein Konto „{name}“ gibt es schon";
        var pw = PasswordError(password);
        if (pw.Length > 0) return pw;
        if (groups.Count > 10) return "Zu viele Gruppen";
        foreach (var g in groups)
        {
            if (!GroupSidValid(g)) return "Ungültige Gruppen-SID";
            if (s.GroupBySid(g) is null) return "Keine lokale Gruppe mit dieser SID auf diesem Gerät";
        }
        return "";
    }

    // PowerShell-Ausgabe (LocalUserTools.ListScript, ConvertTo-Json über @()) → Snapshot.
    public static Snapshot Parse(JsonElement root)
    {
        var o = root.ValueKind == JsonValueKind.Array ? (root.GetArrayLength() > 0 ? root[0] : default) : root;
        string S(JsonElement e, string n) => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
        string? D(JsonElement e, string n) { var x = S(e, n); return x.Length > 0 ? x : null; }
        IEnumerable<JsonElement> A(JsonElement e, string n)
        {
            if (e.ValueKind != JsonValueKind.Object || !e.TryGetProperty(n, out var v)) return Array.Empty<JsonElement>();
            if (v.ValueKind == JsonValueKind.Array) return v.EnumerateArray().ToList();
            return v.ValueKind == JsonValueKind.Null ? Array.Empty<JsonElement>() : new[] { v };
        }
        var computer = S(o, "computer");
        var users = A(o, "users")
            .Select(u => new User(S(u, "sid"), S(u, "name"), S(u, "fullName"),
                u.ValueKind == JsonValueKind.Object && u.TryGetProperty("enabled", out var en) && en.ValueKind == JsonValueKind.True,
                D(u, "lastLogon"), D(u, "passwordExpires")))
            .Where(u => u.Sid.Length > 0 && u.Name.Length > 0).ToList();
        var groups = A(o, "groups")
            .Select(g => new Group(S(g, "sid"), S(g, "name"),
                A(g, "members").Where(m => m.ValueKind == JsonValueKind.String).Select(m => m.GetString() ?? "").Where(m => m.Length > 0).ToList()))
            .Where(g => g.Sid.Length > 0 && g.Name.Length > 0).ToList();
        var services = A(o, "services").Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString() ?? "");
        return new Snapshot(computer, users, groups, ServiceAccounts(services, computer));
    }

    // Ergebnis für den Server (LOCALUSER_LIST). Geschützte Konten tragen den Grund, die Oberfläche zeigt
    // dort keine Knöpfe.
    public static object ListData(Snapshot s) => new
    {
        computer = s.Computer,
        adminGroup = AdminsGroupSid,
        users = s.Users.Select(u =>
        {
            var why = ProtectedReason(s, u);
            return new
            {
                sid = u.Sid, name = u.Name, fullName = u.FullName, enabled = u.Enabled, lastLogon = u.LastLogon,
                passwordExpires = u.PasswordExpires, groups = s.GroupsOf(u.Sid).ToList(), admin = s.IsMember(AdminsGroupSid, u.Sid),
                @protected = why.Length > 0, protectedReason = why,
            };
        }).ToList(),
        groups = s.Groups.Select(g => new { sid = g.Sid, name = g.Name }).ToList(),
    };
}
