using System.Text.Json.Serialization;

namespace Emha.Collector.Core;

// Grundschutz-Felder im Inventar (Agent 2.8, Welle G „Grundschutz"): der Block "security".
// Feldnamen verbindlich nach docs/rmm/grundschutz-felder.md (Vorschlag Spec G2, Abschnitt
// „Zuerst prüfen"). Jedes Feld ist einzeln null, wenn seine Quelle nicht lesbar war — ein
// fehlender Defender oder ein hängender WMI-Anbieter kostet ein Feld, nicht den Block.
public sealed class SecurityInfo
{
    // Mitglieder der lokalen Administratoren (S-1-5-32-544): lokale Konten ohne Rechnernamen,
    // Domänen-/Azure-AD-Konten und -Gruppen als "DOMÄNE\Name" (Gruppen nicht aufgelöst), nicht mehr
    // auflösbare Konten als SID-Zeichenkette. Sortiert, ohne Doppelte.
    [JsonPropertyName("local_admins")] public List<string>? LocalAdmins { get; set; }
    [JsonPropertyName("rdp_enabled")] public bool? RdpEnabled { get; set; }
    [JsonPropertyName("rdp_nla")] public bool? RdpNla { get; set; }
    [JsonPropertyName("smb1_enabled")] public bool? Smb1Enabled { get; set; }
    // null = kein Defender (oder Wert nicht lesbar).
    [JsonPropertyName("defender_tamper_protection")] public bool? DefenderTamperProtection { get; set; }
    [JsonPropertyName("firewall_profiles")] public FirewallProfiles? FirewallProfiles { get; set; }
    // Bildschirmsperre in Minuten (aufgerundet); null = keine Vorgabe gesetzt.
    [JsonPropertyName("screen_lock_minutes")] public int? ScreenLockMinutes { get; set; }
    [JsonPropertyName("collected_at")] public string CollectedAt { get; set; } = "";
}

public sealed class FirewallProfiles
{
    [JsonPropertyName("domain")] public bool? Domain { get; set; }
    [JsonPropertyName("private")] public bool? Private { get; set; }
    [JsonPropertyName("public")] public bool? Public { get; set; }
}

// Reine Auswertung der Rohwerte. Die Windows-Seite (Collectors/SecurityCollector.cs) liest Registry,
// NetLocalGroupGetMembers und dieselben CIM-Klassen, die hinter den Cmdlets stehen:
//   SMBv1           MSFT_SmbServerConfiguration.GetConfiguration() → EnableSMB1Protocol   (Get-SmbServerConfiguration)
//   Manipulationsschutz MSFT_MpComputerStatus.IsTamperProtected                         (Get-MpComputerStatus)
//   Firewall        MSFT_NetFirewallProfile.Enabled, PolicyStore ActiveStore             (Get-NetFirewallProfile -PolicyStore ActiveStore)
// Nativ statt über PowerShell: gemessen 0,2–0,4 s statt 5–8 s (Modul-Autoload), Ziel < 5 s.
internal static class SecurityParse
{
    // WMI liefert bool, GpoBoolean als Zahl (0 False, 1 True, 2 NotConfigured) oder Text. Alles, was
    // kein klares ja/nein ist — NotConfigured, leer, null —, wird unbekannt statt geraten.
    public static bool? Bool(object? value) => value switch
    {
        bool b => b,
        byte or sbyte or short or ushort or int or uint or long or ulong => Convert.ToInt64(value, System.Globalization.CultureInfo.InvariantCulture) switch
        {
            1 => true,
            0 => false,
            _ => null,
        },
        string s => s.Trim().ToLowerInvariant() switch
        {
            "true" or "1" => true,
            "false" or "0" => false,
            _ => null,
        },
        _ => null,
    };

    // Profile (Name, Enabled) aus MSFT_NetFirewallProfile. Ohne ein einziges bekanntes Profil: null.
    public static FirewallProfiles? Firewall(IEnumerable<(string? Name, object? Enabled)> profiles)
    {
        FirewallProfiles? fw = null;
        foreach (var (name, enabled) in profiles)
        {
            var value = Bool(enabled);
            switch ((name ?? "").Trim().ToLowerInvariant())
            {
                case "domain": (fw ??= new()).Domain = value; break;
                case "private": (fw ??= new()).Private = value; break;
                case "public": (fw ??= new()).Public = value; break;
            }
        }
        return fw;
    }

    // RDP: fDenyTSConnections (1 = verboten). Gruppenrichtlinie vor lokaler Einstellung.
    public static bool? RdpEnabled(int? policyDeny, int? localDeny) =>
        (policyDeny ?? localDeny) switch { 1 => false, 0 => true, _ => null };

    // NLA: UserAuthentication (1 = Anmeldung auf Netzwerkebene verlangt). Richtlinie vor RDP-Tcp.
    public static bool? RdpNla(int? policyUserAuth, int? localUserAuth) =>
        (policyUserAuth ?? localUserAuth) switch { 1 => true, 0 => false, _ => null };

    // SMB1-Wert der Registry (LanmanServer\Parameters\SMB1) als Rückfall, wenn der SMB-Anbieter
    // nicht antwortet. Fehlt der Wert, ist der Zustand unbekannt.
    public static bool? Smb1FromRegistry(int? value) => value switch { 0 => false, 1 => true, _ => null };

    // Bildschirmschoner-Richtlinie eines angemeldeten Benutzers (HKU\<SID>\Software\Policies\
    // Microsoft\Windows\Control Panel\Desktop) — REG_SZ, so wie Windows sie schreibt.
    public sealed record ScreenSaverPolicy(string? Active, string? Secure, string? TimeoutSeconds);

    // Effektive Sperre in Minuten: Maschinen-Inaktivitätsgrenze (InactivityTimeoutSecs) und je
    // Benutzer der kennwortgeschützte Bildschirmschoner — was zuerst greift. Über mehrere Benutzer
    // zählt der schlechteste. Ohne jede Vorgabe: null.
    public static int? ScreenLockMinutes(int? inactivitySeconds, IEnumerable<ScreenSaverPolicy> users)
    {
        int? machine = inactivitySeconds is > 0 ? Minutes(inactivitySeconds.Value) : null;
        var list = users.ToList();
        if (list.Count == 0) return machine;
        var worst = 0;
        foreach (var u in list)
        {
            int? user = null;
            if (u.Active?.Trim() == "1" && u.Secure?.Trim() == "1" &&
                int.TryParse(u.TimeoutSeconds?.Trim(), System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var secs) && secs > 0)
                user = Minutes(secs);
            var effective = machine is { } m ? (user is { } x ? Math.Min(m, x) : m) : user;
            if (effective is null) return null;   // dieser Benutzer hat keine Sperre
            worst = Math.Max(worst, effective.Value);
        }
        return worst;
    }

    private static int Minutes(int seconds) => (int)Math.Ceiling(seconds / 60.0);

    // Mitglied der Administratorengruppe → Anzeigename. member: "DOMÄNE\Name" (wie
    // NetLocalGroupGetMembers ihn liefert) oder leer; sid: SID als Zeichenkette.
    public static string AdminName(string? member, string? sid, string machineName)
    {
        var m = (member ?? "").Trim();
        if (m.Length == 0 || m.StartsWith("S-1-", StringComparison.OrdinalIgnoreCase)) return (sid ?? m).Trim();
        var slash = m.IndexOf('\\');
        if (slash > 0 && string.Equals(m[..slash], machineName, StringComparison.OrdinalIgnoreCase)) return m[(slash + 1)..];
        return m;
    }

    public static List<string> NormalizeAdmins(IEnumerable<string> names) =>
        names.Where(n => !string.IsNullOrWhiteSpace(n))
             .Select(n => n.Trim())
             .Distinct(StringComparer.OrdinalIgnoreCase)
             .OrderBy(n => n, StringComparer.OrdinalIgnoreCase)
             .Take(200)
             .ToList();
}
