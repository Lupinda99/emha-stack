using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;
using System.Text.Json;
using Emha.Collector.Core;

namespace Emha.Collector.Tools;

// Lokale Benutzer am Gerät (Agent 2.9, Abgleich Nr. 32): LOCALUSER_LIST, _CREATE, _PASSWORD, _ENABLE, _GROUP.
//
// Lesen: Get-LocalUser/Get-LocalGroup (Name, SID, Status, letzte Anmeldung, Ablauf) und die Anmeldekonten der
// Dienste per PowerShell; Mitglieder je Gruppe über NetLocalGroupGetMembers (Get-LocalGroupMember bricht bei
// verwaisten SIDs ab, siehe SecurityCollector). Ändern: direkt über netapi32 — das Kennwort geht nie über eine
// Befehlszeile (Prozessliste, Protokolle), sondern als Speicherblock in NetUserAdd/NetUserSetInfo, der danach
// überschrieben wird. Regeln (geschützte Konten, letztes aktives Administratorkonto): Core/LocalUserRules.cs.
// Jede Änderung prüft auf einem frisch gelesenen Zustand.
//
// Kein Ergebnistext und kein Protokolleintrag nennt das Kennwort.
[SupportedOSPlatform("windows")]
internal static class LocalUserTools
{
    private const string ListScript =
        "$users = @(Get-LocalUser | ForEach-Object { [pscustomobject]@{ sid = $_.SID.Value; name = $_.Name; fullName = [string]$_.FullName; " +
        "enabled = [bool]$_.Enabled; " +
        "lastLogon = $(if ($_.LastLogon) { $_.LastLogon.ToUniversalTime().ToString('o') } else { $null }); " +
        "passwordExpires = $(if ($_.PasswordExpires) { $_.PasswordExpires.ToUniversalTime().ToString('o') } else { $null }) } }); " +
        "$groups = @(Get-LocalGroup | ForEach-Object { [pscustomobject]@{ sid = $_.SID.Value; name = $_.Name } }); " +
        "$svc = @(Get-CimInstance Win32_Service -Property StartName -ErrorAction SilentlyContinue | ForEach-Object { [string]$_.StartName } | Where-Object { $_ }); " +
        "[pscustomobject]@{ computer = $env:COMPUTERNAME; users = $users; groups = $groups; services = $svc }";

    public static LocalUserRules.Snapshot? Load(CancellationToken ct, out string error)
    {
        var json = PowerShellRunner.Run(ListScript, TimeSpan.FromSeconds(90), out error, ct);
        if (json is null) return null;
        var s = LocalUserRules.Parse(json.Value);
        // Mitglieder je Gruppe (SIDs). Eine Gruppe, deren Mitglieder sich nicht lesen lassen, bleibt leer —
        // für „Administratoren“ hieße das: niemand ist Administrator → jede Sperre wäre „letztes Konto“ und
        // würde abgelehnt. Genau so soll es sein (im Zweifel nichts ändern).
        var groups = s.Groups.Select(g => g with { Members = MembersOf(g.Name) }).ToList();
        return s with { Groups = groups };
    }

    // Domänencontroller (Review Agent-Paket B Nr. 1): jede Aktion ablehnen, auch das Auflisten — dort gibt es
    // keine lokale SAM, und Get-LocalUser/NetUser* träfen Domänenkonten. Die eigene Einordnung des Agenten
    // (ProductType), nicht die des Servers.
    private static CommandRunner.Outcome? RefuseOnDomainController()
    {
        var why = LocalUserRules.DomainControllerError(AgentIdentityStore.ProductType);
        return why.Length > 0 ? new(false, 2, why) : null;
    }

    public static CommandRunner.Outcome List(CancellationToken ct)
    {
        if (RefuseOnDomainController() is { } dc) return dc;
        var s = Load(ct, out var error);
        if (s is null) return new(false, 1, $"Lokale Benutzer nicht lesbar: {error}");
        return new(true, 0, $"{s.Users.Count} lokale Benutzer, {s.Groups.Count} Gruppen", LocalUserRules.ListData(s));
    }

    public static CommandRunner.Outcome Create(JsonElement pars, string password, CancellationToken ct)
    {
        if (RefuseOnDomainController() is { } dc) return dc;
        var name = CommandRunner.Str(pars, "name").Trim();
        var fullName = CommandRunner.Str(pars, "fullName").Trim();
        var groups = pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty("groups", out var g) && g.ValueKind == JsonValueKind.Array
            ? g.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.String).Select(e => e.GetString() ?? "").ToList()
            : new List<string>();
        var s = Load(ct, out var error);
        if (s is null) return new(false, 1, $"Lokale Benutzer nicht lesbar: {error}");
        var why = LocalUserRules.CreateError(s, name, password, groups);
        if (why.Length > 0) return new(false, 2, why);
        if (!LocalUserRules.FullNameValid(fullName)) return new(false, 2, "Ungültiger voller Name");

        var rc = AddUser(name, password);
        if (rc != 0) return new(false, 1, $"Konto nicht angelegt: {NetError(rc)}");
        var problems = new List<string>();
        if (fullName.Length > 0)
        {
            var r = SetFullName(name, fullName);
            if (r != 0) problems.Add($"voller Name: {NetError(r)}");
        }
        foreach (var sid in groups)
        {
            var group = s.GroupBySid(sid)!;
            var r = GroupMember(group.Name, LookupSid(name), add: true);
            if (r != 0 && r != ErrMemberInAlias) problems.Add($"Gruppe {group.Name}: {NetError(r)}");
        }
        if (CommandRunner.Bool(pars, "mustChange") && !ExpirePassword(name, out var e)) problems.Add($"„Kennwort ändern“: {e}");
        var text = $"Konto „{name}“ angelegt{(groups.Count > 0 ? $" (Gruppen: {string.Join(", ", groups.Select(x => s.GroupBySid(x)!.Name))})" : "")}";
        Config.Log($"Lokale Benutzer: {text}{(problems.Count > 0 ? $" — mit Problemen ({problems.Count})" : "")}");
        return problems.Count == 0 ? new(true, 0, text) : new(false, 1, $"{text}, aber: {string.Join("; ", problems)}");
    }

    public static CommandRunner.Outcome SetPassword(string sid, string password, bool mustChange, CancellationToken ct)
    {
        if (RefuseOnDomainController() is { } dc) return dc;
        var pw = LocalUserRules.PasswordError(password);
        if (pw.Length > 0) return new(false, 2, pw);
        var s = Load(ct, out var error);
        if (s is null) return new(false, 1, $"Lokale Benutzer nicht lesbar: {error}");
        var why = LocalUserRules.ChangeError(s, LocalUserRules.Action.Password, sid);
        if (why.Length > 0) return new(false, 2, why);
        var u = s.UserBySid(sid)!;
        var rc = SetPasswordNative(u.Name, password);
        if (rc != 0) return new(false, 1, $"Kennwort nicht gesetzt: {NetError(rc)}");
        Config.Log($"Lokale Benutzer: Kennwort für „{u.Name}“ gesetzt");
        if (mustChange && !ExpirePassword(u.Name, out var e)) return new(false, 1, $"Kennwort für „{u.Name}“ gesetzt, aber „bei Anmeldung ändern“ nicht: {e}");
        return new(true, 0, $"Kennwort für „{u.Name}“ gesetzt{(mustChange ? " — bei der nächsten Anmeldung zu ändern" : "")}");
    }

    public static CommandRunner.Outcome Enable(string sid, bool enabled, CancellationToken ct)
    {
        if (RefuseOnDomainController() is { } dc) return dc;
        var s = Load(ct, out var error);
        if (s is null) return new(false, 1, $"Lokale Benutzer nicht lesbar: {error}");
        var why = LocalUserRules.ChangeError(s, enabled ? LocalUserRules.Action.Enable : LocalUserRules.Action.Disable, sid);
        if (why.Length > 0) return new(false, 2, why);
        var u = s.UserBySid(sid)!;
        var rc = SetDisabled(u.Name, !enabled);
        if (rc != 0) return new(false, 1, $"Nicht geändert: {NetError(rc)}");
        Config.Log($"Lokale Benutzer: „{u.Name}“ {(enabled ? "entsperrt" : "gesperrt")}");
        return new(true, 0, $"„{u.Name}“ {(enabled ? "entsperrt" : "gesperrt")}");
    }

    public static CommandRunner.Outcome Group(string sid, string groupSid, bool member, CancellationToken ct)
    {
        if (RefuseOnDomainController() is { } dc) return dc;
        var s = Load(ct, out var error);
        if (s is null) return new(false, 1, $"Lokale Benutzer nicht lesbar: {error}");
        var why = LocalUserRules.ChangeError(s, member ? LocalUserRules.Action.GroupAdd : LocalUserRules.Action.GroupRemove, sid, groupSid);
        if (why.Length > 0) return new(false, 2, why);
        var u = s.UserBySid(sid)!;
        var g = s.GroupBySid(groupSid)!;
        var rc = GroupMember(g.Name, new SecurityIdentifier(u.Sid), add: member);
        if (rc == ErrMemberInAlias) return new(true, 0, $"„{u.Name}“ ist schon Mitglied von „{g.Name}“");
        if (rc == ErrMemberNotInAlias) return new(true, 0, $"„{u.Name}“ ist kein Mitglied von „{g.Name}“");
        if (rc != 0) return new(false, 1, $"Nicht geändert: {NetError(rc)}");
        Config.Log($"Lokale Benutzer: „{u.Name}“ {(member ? "in" : "aus")} „{g.Name}“");
        return new(true, 0, member ? $"„{u.Name}“ in „{g.Name}“ aufgenommen" : $"„{u.Name}“ aus „{g.Name}“ entfernt");
    }

    // --- netapi32 -------------------------------------------------------------------------------------

    private const int ErrMemberNotInAlias = 1377;
    private const int ErrMemberInAlias = 1378;
    private const uint UfScript = 0x0001;
    private const uint UfAccountDisable = 0x0002;
    private const uint UfNormalAccount = 0x0200;

    [StructLayout(LayoutKind.Sequential)]
    private struct USER_INFO_1
    {
        public IntPtr Name;
        public IntPtr Password;
        public uint PasswordAge;
        public uint Priv;
        public IntPtr HomeDir;
        public IntPtr Comment;
        public uint Flags;
        public IntPtr ScriptPath;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct USER_INFO_1003 { public IntPtr Password; }

    [StructLayout(LayoutKind.Sequential)]
    private struct USER_INFO_1008 { public uint Flags; }

    [StructLayout(LayoutKind.Sequential)]
    private struct USER_INFO_1011 { public IntPtr FullName; }

    [StructLayout(LayoutKind.Sequential)]
    private struct LOCALGROUP_MEMBERS_INFO_0 { public IntPtr Sid; }

    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int NetUserAdd(string? server, int level, ref USER_INFO_1 buf, out int parmErr);

    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int NetUserSetInfo(string? server, string user, int level, IntPtr buf, out int parmErr);

    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int NetUserGetInfo(string? server, string user, int level, out IntPtr buf);

    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int NetLocalGroupAddMembers(string? server, string group, int level, ref LOCALGROUP_MEMBERS_INFO_0 buf, int count);

    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int NetLocalGroupDelMembers(string? server, string group, int level, ref LOCALGROUP_MEMBERS_INFO_0 buf, int count);

    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int NetLocalGroupGetMembers(string? server, string group, int level, out IntPtr buffer, int prefMaxLen,
        out int entriesRead, out int totalEntries, ref IntPtr resumeHandle);

    [DllImport("netapi32.dll")]
    private static extern int NetApiBufferFree(IntPtr buffer);

    private static int AddUser(string name, string password)
    {
        var info = new USER_INFO_1
        {
            Name = Marshal.StringToHGlobalUni(name),
            Password = Marshal.StringToHGlobalUni(password),
            Priv = 1, // USER_PRIV_USER — die Rechte kommen über Gruppen
            Flags = UfScript | UfNormalAccount,
        };
        try
        {
            return NetUserAdd(null, 1, ref info, out _);
        }
        finally
        {
            Marshal.FreeHGlobal(info.Name);
            Marshal.ZeroFreeGlobalAllocUnicode(info.Password);
        }
    }

    private static int SetPasswordNative(string name, string password)
    {
        var info = new USER_INFO_1003 { Password = Marshal.StringToHGlobalUni(password) };
        var buf = Marshal.AllocHGlobal(Marshal.SizeOf<USER_INFO_1003>());
        try
        {
            Marshal.StructureToPtr(info, buf, false);
            return NetUserSetInfo(null, name, 1003, buf, out _);
        }
        finally
        {
            Marshal.FreeHGlobal(buf);
            Marshal.ZeroFreeGlobalAllocUnicode(info.Password);
        }
    }

    private static int SetFullName(string name, string fullName)
    {
        var info = new USER_INFO_1011 { FullName = Marshal.StringToHGlobalUni(fullName) };
        var buf = Marshal.AllocHGlobal(Marshal.SizeOf<USER_INFO_1011>());
        try
        {
            Marshal.StructureToPtr(info, buf, false);
            return NetUserSetInfo(null, name, 1011, buf, out _);
        }
        finally
        {
            Marshal.FreeHGlobal(buf);
            Marshal.FreeHGlobal(info.FullName);
        }
    }

    private static int SetDisabled(string name, bool disabled)
    {
        var rc = NetUserGetInfo(null, name, 1, out var p);
        if (rc != 0) return rc;
        uint flags;
        try { flags = Marshal.PtrToStructure<USER_INFO_1>(p).Flags; }
        finally { NetApiBufferFree(p); }
        var info = new USER_INFO_1008 { Flags = disabled ? flags | UfAccountDisable : flags & ~UfAccountDisable };
        var buf = Marshal.AllocHGlobal(Marshal.SizeOf<USER_INFO_1008>());
        try
        {
            Marshal.StructureToPtr(info, buf, false);
            return NetUserSetInfo(null, name, 1008, buf, out _);
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    private static int GroupMember(string group, SecurityIdentifier sid, bool add)
    {
        var bytes = new byte[sid.BinaryLength];
        sid.GetBinaryForm(bytes, 0);
        var p = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, p, bytes.Length);
            var m = new LOCALGROUP_MEMBERS_INFO_0 { Sid = p };
            return add ? NetLocalGroupAddMembers(null, group, 0, ref m, 1) : NetLocalGroupDelMembers(null, group, 0, ref m, 1);
        }
        finally { Marshal.FreeHGlobal(p); }
    }

    private static SecurityIdentifier LookupSid(string name) =>
        (SecurityIdentifier)new NTAccount(Environment.MachineName, name).Translate(typeof(SecurityIdentifier));

    private static List<string> MembersOf(string group)
    {
        var sids = new List<string>();
        var resume = IntPtr.Zero;
        const int MoreData = 234;
        int rc;
        do
        {
            rc = NetLocalGroupGetMembers(null, group, 0, out var buffer, -1, out var read, out _, ref resume);
            if (rc != 0 && rc != MoreData) break;
            try
            {
                var size = Marshal.SizeOf<LOCALGROUP_MEMBERS_INFO_0>();
                for (var i = 0; i < read; i++)
                {
                    var m = Marshal.PtrToStructure<LOCALGROUP_MEMBERS_INFO_0>(buffer + i * size);
                    if (m.Sid != IntPtr.Zero) sids.Add(new SecurityIdentifier(m.Sid).Value);
                }
            }
            finally { if (buffer != IntPtr.Zero) NetApiBufferFree(buffer); }
        } while (rc == MoreData);
        return sids;
    }

    // „Kennwort bei der nächsten Anmeldung ändern“: PasswordExpired über ADSI. Ohne Kennwort. Der Name des
    // Kontos (vom Gerät gelesen, kann umbenannt sein) steht NIE im Skripttext (Review Agent-Paket B Nr. 2:
    // PowerShell liest auch ‘ ’ ‚ ‛ als Anführungszeichen) — er geht als Umgebungsvariable mit, und nur,
    // wenn er aus Zeichen besteht, die Windows in Kontonamen erlaubt (LocalUserRules.DeviceNameSafe).
    private const string ExpireScript =
        "$u = [ADSI]('WinNT://' + $env:COMPUTERNAME + '/' + $env:EMHA_LOCALUSER_NAME + ',user'); $u.PasswordExpired = 1; $u.SetInfo(); 'ok'";

    private static bool ExpirePassword(string name, out string error)
    {
        if (!LocalUserRules.DeviceNameSafe(name)) { error = "Kontoname mit unzulässigen Zeichen"; return false; }
        var env = new Dictionary<string, string> { ["EMHA_LOCALUSER_NAME"] = name };
        return PowerShellRunner.Run(ExpireScript, TimeSpan.FromSeconds(30), out error, default, env) is not null;
    }

    // NET_API_STATUS → Satz. Nennt nie Eingaben (Kennwort).
    private static string NetError(int rc) => rc switch
    {
        5 => "Zugriff verweigert",
        86 or 2203 or 1325 or 2245 => "Kennwort entspricht nicht der Kennwortrichtlinie des Geräts (Länge, Komplexität oder Verlauf)",
        1376 or 2220 => "Gruppe nicht gefunden",
        1387 => "Konto nicht gefunden",
        2221 => "Benutzer nicht gefunden",
        2224 => "Ein Konto mit diesem Namen gibt es schon",
        2226 => "Nur auf einem Domänencontroller möglich",
        2452 => "Windows lehnt ab: letztes Administratorkonto",
        _ => $"Windows-Fehler {rc}",
    };
}
