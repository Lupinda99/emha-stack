using System.Diagnostics;
using System.Management;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;
using Emha.Collector.Core;
using Microsoft.Win32;

namespace Emha.Collector.Collectors;

// Grundschutz-Felder (Agent 2.8): der Block "security" im Vollinventar, Feldnamen nach
// docs/rmm/grundschutz-felder.md (Core/SecurityParse.cs). Nur lesend.
//
// Laufzeit unter fünf Sekunden, gemessen 0,2–0,4 s: alles nativ. Registry und lokale Gruppe
// direkt, SMBv1/Manipulationsschutz/Firewall über dieselben CIM-Klassen, die hinter
// Get-SmbServerConfiguration, Get-MpComputerStatus und Get-NetFirewallProfile stehen — der Umweg
// über PowerShell kostete 5–8 s, fast nur fürs Laden der Module. Die drei CIM-Abfragen laufen
// parallel; was nach vier Sekunden nicht da ist, bleibt null. Jede Quelle einzeln fehlertolerant.
[SupportedOSPlatform("windows")]
internal static class SecurityCollector
{
    private static readonly TimeSpan Budget = TimeSpan.FromSeconds(4);

    // Liefert den Block und eine Zeile für collector.modules (was gefehlt hat).
    public static (SecurityInfo Info, string Notes) Collect()
    {
        var watch = Stopwatch.StartNew();
        var info = new SecurityInfo { CollectedAt = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", System.Globalization.CultureInfo.InvariantCulture) };
        var notes = new List<string>();

        // Auch die lokale Gruppe parallel: auf einem Notebook ohne Verbindung zur Domäne kann das
        // Auflösen der Domänenmitglieder hängen.
        var admins = Task.Run(LocalAdministrators);
        var smb = Task.Run(Smb1);
        var tamper = Task.Run(TamperProtection);
        var firewall = Task.Run(Firewall);

        using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        const string policyTs = @"SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services";
        info.RdpEnabled = SecurityParse.RdpEnabled(Dword(hklm, policyTs, "fDenyTSConnections"),
            Dword(hklm, @"SYSTEM\CurrentControlSet\Control\Terminal Server", "fDenyTSConnections"));
        info.RdpNla = SecurityParse.RdpNla(Dword(hklm, policyTs, "UserAuthentication"),
            Dword(hklm, @"SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp", "UserAuthentication"));
        try
        {
            info.ScreenLockMinutes = SecurityParse.ScreenLockMinutes(
                Dword(hklm, @"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System", "InactivityTimeoutSecs"),
                ScreenSaverPolicies());
        }
        catch (Exception ex)
        {
            notes.Add($"Bildschirmsperre: {ex.Message}");
        }

        // Was schon fertig ist, zählt immer; gewartet wird nur auf den Rest des Budgets.
        T? Wait<T>(Task<T> task, string label)
        {
            if (!task.IsCompleted)
            {
                var left = Budget - watch.Elapsed;
                if (left <= TimeSpan.Zero || !((IAsyncResult)task).AsyncWaitHandle.WaitOne(left))
                {
                    notes.Add($"{label}: keine Antwort in {Budget.TotalSeconds:0} s");
                    return default;
                }
            }
            if (task.IsCompletedSuccessfully) return task.Result;
            notes.Add($"{label}: {Shorten(task.Exception?.GetBaseException().Message ?? "Fehler")}");
            return default;
        }
        info.LocalAdmins = Wait(admins, "Administratoren");
        info.Smb1Enabled = Wait(smb, "SMB")
            ?? SecurityParse.Smb1FromRegistry(Dword(hklm, @"SYSTEM\CurrentControlSet\Services\LanmanServer\Parameters", "SMB1"));
        info.DefenderTamperProtection = Wait(tamper, "Defender");
        info.FirewallProfiles = Wait(firewall, "Firewall");

        if (watch.Elapsed > TimeSpan.FromSeconds(5)) notes.Add($"Laufzeit {watch.Elapsed.TotalSeconds:0.0} s");
        return (info, string.Join("; ", notes));
    }

    // Get-SmbServerConfiguration ist die statische Methode GetConfiguration — eine Aufzählung der
    // Klasse liefert nichts.
    private static bool? Smb1()
    {
        var scope = new ManagementScope(@"root\Microsoft\Windows\SMB");
        scope.Connect();
        using var cls = new ManagementClass(scope, new ManagementPath("MSFT_SmbServerConfiguration"), null);
        using var result = cls.InvokeMethod("GetConfiguration", null, null);
        return result?["Output"] is ManagementBaseObject o ? SecurityParse.Bool(o["EnableSMB1Protocol"]) : null;
    }

    // Ohne Defender (Fremd-Virenschutz, Server ohne das Feature) gibt es den Namensraum nicht: null,
    // nicht "aus". Ältere Defender-Stände kennen IsTamperProtected nicht: ebenfalls null.
    private static bool? TamperProtection()
    {
        const string ns = @"root\Microsoft\Windows\Defender";
        if (!Wmi.NamespaceExists(ns)) return null;
        foreach (var o in Wmi.Query("SELECT IsTamperProtected FROM MSFT_MpComputerStatus", ns))
        {
            using (o) return SecurityParse.Bool(o["IsTamperProtected"]);
        }
        return null;
    }

    // Wirksamer Regelsatz (ActiveStore: lokal + Gruppenrichtlinie + MDM), wie
    // Get-NetFirewallProfile -PolicyStore ActiveStore und das Isolier-Skript ihn prüfen.
    private static FirewallProfiles? Firewall()
    {
        var scope = new ManagementScope(@"root\StandardCimv2");
        scope.Connect();
        var options = new System.Management.EnumerationOptions
        {
            ReturnImmediately = true,
            Rewindable = false,
            Timeout = Budget,
            Context = new ManagementNamedValueCollection { { "PolicyStore", "ActiveStore" } },
        };
        using var searcher = new ManagementObjectSearcher(scope, new ObjectQuery("SELECT Name, Enabled FROM MSFT_NetFirewallProfile"), options);
        using var all = searcher.Get();
        var profiles = new List<(string?, object?)>();
        foreach (var item in all)
        {
            using (item) profiles.Add((item["Name"]?.ToString(), item["Enabled"]));
        }
        return SecurityParse.Firewall(profiles);
    }

    private static int? Dword(RegistryKey hklm, string path, string name)
    {
        try
        {
            using var key = hklm.OpenSubKey(path);
            return key?.GetValue(name) switch { int i => i, long l => (int)l, string s when int.TryParse(s, out var p) => p, _ => null };
        }
        catch
        {
            return null;
        }
    }

    // Bildschirmschoner-Richtlinie je geladenem Benutzerprofil (angemeldete Benutzer). Lokale
    // Konten (S-1-5-21-…) und Azure-AD-Konten (S-1-12-1-…); _Classes und Dienstkonten nicht.
    private static List<SecurityParse.ScreenSaverPolicy> ScreenSaverPolicies()
    {
        var list = new List<SecurityParse.ScreenSaverPolicy>();
        using var users = RegistryKey.OpenBaseKey(RegistryHive.Users, RegistryView.Registry64);
        foreach (var sid in users.GetSubKeyNames())
        {
            if (!(sid.StartsWith("S-1-5-21-", StringComparison.Ordinal) || sid.StartsWith("S-1-12-1-", StringComparison.Ordinal))
                || sid.EndsWith("_Classes", StringComparison.OrdinalIgnoreCase)) continue;
            using var key = users.OpenSubKey($@"{sid}\Software\Policies\Microsoft\Windows\Control Panel\Desktop");
            list.Add(new(key?.GetValue("ScreenSaveActive")?.ToString(), key?.GetValue("ScreenSaverIsSecure")?.ToString(), key?.GetValue("ScreenSaveTimeOut")?.ToString()));
        }
        return list;
    }

    // --- Lokale Administratoren über NetLocalGroupGetMembers (Ebene 2) ---------------------------
    //
    // Nicht Get-LocalGroupMember: das bricht bei verwaisten SIDs und Azure-AD-Mitgliedern mit
    // „Failed to compare two elements" ab — genau auf den Rechnern, die man prüfen will. Die Gruppe
    // heißt je nach Sprache anders („Administratoren"), deshalb über die SID S-1-5-32-544.

    [StructLayout(LayoutKind.Sequential)]
    private struct LOCALGROUP_MEMBERS_INFO_2
    {
        public IntPtr Sid;
        public int SidUsage;
        public IntPtr DomainAndName;
    }

    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int NetLocalGroupGetMembers(string? server, string group, int level, out IntPtr buffer, int prefMaxLen,
        out int entriesRead, out int totalEntries, ref IntPtr resumeHandle);

    [DllImport("netapi32.dll")]
    private static extern int NetApiBufferFree(IntPtr buffer);

    private static List<string> LocalAdministrators()
    {
        var account = (NTAccount)new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null).Translate(typeof(NTAccount));
        var group = account.Value.Contains('\\') ? account.Value[(account.Value.IndexOf('\\') + 1)..] : account.Value;
        var names = new List<string>();
        var resume = IntPtr.Zero;
        const int MoreData = 234;
        int rc;
        do
        {
            rc = NetLocalGroupGetMembers(null, group, 2, out var buffer, -1, out var read, out _, ref resume);
            if (rc != 0 && rc != MoreData) throw new InvalidOperationException($"NetLocalGroupGetMembers: Fehler {rc}");
            try
            {
                var size = Marshal.SizeOf<LOCALGROUP_MEMBERS_INFO_2>();
                for (var i = 0; i < read; i++)
                {
                    var m = Marshal.PtrToStructure<LOCALGROUP_MEMBERS_INFO_2>(buffer + i * size);
                    var sid = m.Sid != IntPtr.Zero ? new SecurityIdentifier(m.Sid).Value : "";
                    var name = m.DomainAndName != IntPtr.Zero ? Marshal.PtrToStringUni(m.DomainAndName) : "";
                    // SidTypeDeletedAccount (6) / SidTypeUnknown (8): nur noch die SID
                    names.Add(SecurityParse.AdminName(m.SidUsage is 6 or 8 ? "" : name, sid, Environment.MachineName));
                }
            }
            finally
            {
                if (buffer != IntPtr.Zero) NetApiBufferFree(buffer);
            }
        } while (rc == MoreData);
        return SecurityParse.NormalizeAdmins(names);
    }

    private static string Shorten(string s)
    {
        var line = s.Replace('\r', ' ').Replace('\n', ' ').Trim();
        return line.Length <= 160 ? line : line[..160] + "…";
    }
}
