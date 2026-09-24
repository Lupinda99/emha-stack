using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace Emha.Collector.Tools;

// Wiederherstellungsschlüssel und lokales Admin-Kennwort (seit 2.6, Masterplan Kap. 100):
//
//   BitLocker   Die Wiederherstellungskennwörter aller Laufwerke gehen verschlüsselt an den Server,
//               wenn sie sich geändert haben (täglich geprüft) oder auf Anforderung. Lokal liegt nur
//               ein Hash, nie der Schlüssel.
//   LAPS        Richtlinie lapsEnabled: ein lokales Administratorkonto bekommt regelmäßig ein neues
//               Zufallskennwort. Reihenfolge: erst beim Server als "ausstehend" hinterlegen, dann
//               lokal setzen, dann bestätigen. Scheitert das lokale Setzen, bleibt auf dem Server
//               das bisherige Kennwort gültig — es geht nie ein Kennwort verloren, das auf dem Gerät
//               gilt. Kein Kennwort taucht in einer Befehlszeile auf (Windows-API statt net.exe).
//               Auf Domänencontrollern gibt es keine lokalen Konten — dort nichts.
[SupportedOSPlatform("windows")]
internal static class SecretsTools
{
    private static string BitLockerHashFile => Path.Combine(Config.DataDir, "bitlocker.hash");
    private static string LapsStampFile => Path.Combine(Config.DataDir, "laps.stamp");
    // Server-ID eines Kennworts, das lokal gesetzt, beim Server aber noch nicht bestätigt ist.
    private static string LapsPendingFile => Path.Combine(Config.DataDir, "laps.pending");

    private const string BitLockerScript = @"
Get-BitLockerVolume | ForEach-Object {
  $mp = $_.MountPoint
  $_.KeyProtector | Where-Object { $_.KeyProtectorType -eq 'RecoveryPassword' } | ForEach-Object {
    [pscustomobject]@{ volume = [string]$mp; id = [string]$_.KeyProtectorId; password = [string]$_.RecoveryPassword }
  }
}";

    // force: auch senden, wenn sich nichts geändert hat (Knopf in der Oberfläche).
    public static async Task<CommandRunner.Outcome> BackupBitLockerAsync(string serverUrl, bool force, CancellationToken ct = default)
    {
        var json = PowerShellRunner.Run(BitLockerScript, TimeSpan.FromMinutes(2), out var error, ct);
        if (json is null)
        {
            // Ohne BitLocker-Modul (Home-Edition, Server ohne Feature) gibt es schlicht nichts zu sichern.
            if (error.Contains("Get-BitLockerVolume", StringComparison.OrdinalIgnoreCase)) return new(true, 0, "BitLocker ist auf diesem Gerät nicht verfügbar");
            return new(false, 1, $"BitLocker nicht lesbar: {error}");
        }
        var items = new List<Dictionary<string, string>>();
        foreach (var e in json.Value.ValueKind == JsonValueKind.Array ? json.Value.EnumerateArray() : Enumerable.Empty<JsonElement>())
        {
            var pw = PowerShellRunner.Str(e, "password");
            if (pw.Length == 0) continue;
            items.Add(new() { ["label"] = PowerShellRunner.Str(e, "volume"), ["keyId"] = PowerShellRunner.Str(e, "id"), ["secret"] = pw });
        }
        if (items.Count == 0) return new(true, 0, "Keine BitLocker-Wiederherstellungskennwörter auf diesem Gerät");
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join("|", items.Select(i => $"{i["label"]}:{i["keyId"]}:{i["secret"]}")))));
        if (!force && File.Exists(BitLockerHashFile) && File.ReadAllText(BitLockerHashFile).Trim() == hash)
            return new(true, 0, "BitLocker-Schlüssel unverändert");
        var body = JsonSerializer.Serialize(new Dictionary<string, object> { ["kind"] = "bitlocker", ["items"] = items });
        var r = await new ApiClient(serverUrl).PostJsonAsync(Config.LoadCredential(), "/api/agent/v1/secrets", body, ct);
        if (!r.Ok) return new(false, 1, $"BitLocker-Schlüssel nicht gesichert: {ApiClient.Describe(r)}");
        Config.EnsureDataDir();
        File.WriteAllText(BitLockerHashFile, hash);
        return new(true, 0, $"{items.Count} BitLocker-Schlüssel gesichert");
    }

    // --- LAPS -------------------------------------------------------------------------------------

    public static bool LapsDue()
    {
        if (!Policy.Bool("lapsEnabled")) return false;
        if (File.Exists(LapsPendingFile)) return true;   // Bestätigung nachholen
        var days = Math.Clamp(Policy.Int("lapsRotateDays"), 1, 365);
        try
        {
            if (File.Exists(LapsStampFile))
            {
                var parts = File.ReadAllText(LapsStampFile).Trim().Split('|');
                // Konto gewechselt (Richtlinie) → sofort neu.
                if (parts.Length == 2 && parts[1] == Policy.Text("lapsAccount") &&
                    DateTime.TryParse(parts[0], null, System.Globalization.DateTimeStyles.RoundtripKind, out var at))
                    return DateTime.UtcNow - at.ToUniversalTime() >= TimeSpan.FromDays(days);
            }
        }
        catch { }
        return true;
    }

    public static async Task<CommandRunner.Outcome> RotateLapsAsync(string serverUrl, CancellationToken ct = default)
    {
        if (IsDomainController()) return new(false, 2, "Domänencontroller haben keine lokalen Konten");
        var mode = Policy.Text("lapsAccount");
        string account;
        if (mode == "builtin")
        {
            account = BuiltinAdminName();
            if (account.Length == 0) return new(false, 1, "Eingebautes Administratorkonto nicht gefunden");
        }
        else account = "emha-admin";

        var api = new ApiClient(serverUrl);
        var credential = Config.LoadCredential();

        // Erst eine offene Bestätigung nachholen (Review 2026-09-24): das lokal geltende Kennwort
        // steht beim Server als "ausstehend" — ohne Bestätigung darf keine neue Rotation beginnen,
        // sonst verlöre der Server das einzige gültige Kennwort.
        if (File.Exists(LapsPendingFile))
        {
            var pendingId = int.TryParse(File.ReadAllText(LapsPendingFile).Trim(), out var pid) ? pid : 0;
            var rc = await api.PostJsonAsync(credential, "/api/agent/v1/secrets/confirm", JsonSerializer.Serialize(new Dictionary<string, int> { ["id"] = pendingId }), ct);
            if (!rc.Ok && rc.Status != System.Net.HttpStatusCode.NotFound) return new(false, 1, $"Bestätigung weiter offen: {ApiClient.Describe(rc)}");
            File.Delete(LapsPendingFile);
            File.WriteAllText(LapsStampFile, $"{DateTime.UtcNow:o}|{mode}");
            return new(true, 0, "Ausstehendes Kennwort beim Server bestätigt");
        }

        var password = NewPassword();
        var body = JsonSerializer.Serialize(new Dictionary<string, object>
        {
            ["kind"] = "laps", ["items"] = new[] { new Dictionary<string, string> { ["label"] = account, ["keyId"] = "", ["secret"] = password } },
            ["state"] = "pending",
        });
        var r = await api.PostJsonAsync(credential, "/api/agent/v1/secrets", body, ct);
        if (!r.Ok) return new(false, 1, $"Server nimmt das Kennwort nicht an: {ApiClient.Describe(r)}");
        int id;
        try
        {
            using var doc = JsonDocument.Parse(r.Body);
            id = doc.RootElement.GetProperty("ids")[0].GetInt32();
        }
        catch { return new(false, 1, "Unerwartete Antwort des Servers"); }

        var err = SetLocalAdmin(account, password, create: mode != "builtin");
        if (err.Length > 0)
        {
            await api.PostJsonAsync(credential, "/api/agent/v1/secrets/discard", JsonSerializer.Serialize(new Dictionary<string, int> { ["id"] = id }), ct);
            return new(false, 1, $"Kennwort nicht gesetzt: {err}");
        }
        Config.EnsureDataDir();
        File.WriteAllText(LapsPendingFile, id.ToString());
        var c = await api.PostJsonAsync(credential, "/api/agent/v1/secrets/confirm", JsonSerializer.Serialize(new Dictionary<string, int> { ["id"] = id }), ct);
        if (!c.Ok)
        {
            // Lokal gilt das neue Kennwort; der Server hat es als "ausstehend" (und zeigt es so an).
            // Die Bestätigung holt der nächste stündliche Lauf nach (LapsDue).
            Config.Log($"LAPS: Bestätigung fehlgeschlagen ({ApiClient.Describe(c)}) — wird nachgeholt");
            return new(true, 0, $"Kennwort für {account} neu gesetzt, Bestätigung folgt");
        }
        File.Delete(LapsPendingFile);
        File.WriteAllText(LapsStampFile, $"{DateTime.UtcNow:o}|{mode}");
        return new(true, 0, $"Kennwort für {account} neu gesetzt");
    }

    // 20 Zeichen aus einem Alphabet ohne Verwechsler (0/O, 1/l/I), mindestens je ein Groß-, Klein-
    // buchstabe, Ziffer und Sonderzeichen — erfüllt jede übliche Kennwortrichtlinie.
    internal static string NewPassword()
    {
        const string upper = "ABCDEFGHJKLMNPQRSTUVWXYZ", lower = "abcdefghijkmnopqrstuvwxyz", digits = "23456789", symbols = "#%+-=?@_";
        var all = upper + lower + digits + symbols;
        var chars = new List<char>
        {
            upper[RandomNumberGenerator.GetInt32(upper.Length)], lower[RandomNumberGenerator.GetInt32(lower.Length)],
            digits[RandomNumberGenerator.GetInt32(digits.Length)], symbols[RandomNumberGenerator.GetInt32(symbols.Length)],
        };
        while (chars.Count < 20) chars.Add(all[RandomNumberGenerator.GetInt32(all.Length)]);
        for (var i = chars.Count - 1; i > 0; i--)
        {
            var j = RandomNumberGenerator.GetInt32(i + 1);
            (chars[i], chars[j]) = (chars[j], chars[i]);
        }
        return new string(chars.ToArray());
    }

    private static bool IsDomainController()
    {
        foreach (var o in Wmi.Query("SELECT ProductType FROM Win32_OperatingSystem"))
            return Wmi.Num(o, "ProductType") == 2;
        return false;
    }

    // Das eingebaute Administratorkonto hat immer die RID 500; der Name ist je Sprache verschieden
    // (Administrator, Administrateur …) und oft umbenannt.
    private static string BuiltinAdminName()
    {
        foreach (var o in Wmi.Query("SELECT Name, SID FROM Win32_UserAccount WHERE LocalAccount = TRUE"))
        {
            var sid = Wmi.Str(o, "SID");
            if (sid.EndsWith("-500")) return Wmi.Str(o, "Name");
        }
        return "";
    }

    // --- netapi32 -------------------------------------------------------------------------------

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct USER_INFO_1
    {
        public string name, password;
        public int password_age, priv;
        public string? home_dir, comment;
        public int flags;
        public string? script_path;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct USER_INFO_1003 { public string password; }

    [StructLayout(LayoutKind.Sequential)]
    private struct USER_INFO_1008 { public int flags; }

    [StructLayout(LayoutKind.Sequential)]
    private struct LOCALGROUP_MEMBERS_INFO_0 { public IntPtr sid; }

    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)] private static extern int NetUserAdd(string? server, int level, ref USER_INFO_1 buf, out int parmErr);
    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)] private static extern int NetUserSetInfo(string? server, string user, int level, ref USER_INFO_1003 buf, out int parmErr);
    [DllImport("netapi32.dll", CharSet = CharSet.Unicode, EntryPoint = "NetUserSetInfo")] private static extern int NetUserSetFlags(string? server, string user, int level, ref USER_INFO_1008 buf, out int parmErr);
    [DllImport("netapi32.dll", CharSet = CharSet.Unicode)] private static extern int NetLocalGroupAddMembers(string? server, string group, int level, ref LOCALGROUP_MEMBERS_INFO_0 buf, int count);

    private const int USER_PRIV_USER = 1, UF_SCRIPT = 0x1, UF_DONT_EXPIRE_PASSWD = 0x10000;
    private const int NERR_UserExists = 2224, ERROR_MEMBER_IN_ALIAS = 1378;

    private static string SetLocalAdmin(string account, string password, bool create)
    {
        var info = new USER_INFO_1003 { password = password };
        var rc = NetUserSetInfo(null, account, 1003, ref info, out _);
        if (rc == 2221 /* NERR_UserNotFound */ && create)
        {
            var add = new USER_INFO_1
            {
                name = account, password = password, priv = USER_PRIV_USER, flags = UF_SCRIPT | UF_DONT_EXPIRE_PASSWD,
                comment = $"Von {Brand.Name} verwaltetes Administratorkonto (Kennwort im RMM)",
            };
            rc = NetUserAdd(null, 1, ref add, out _);
            if (rc != 0 && rc != NERR_UserExists) return $"Konto anlegen: Fehler {rc}";
        }
        else if (rc != 0) return $"Kennwort setzen: Fehler {rc}";

        // Beim eingebauten Konto bleibt der Zustand, wie er ist (wie bei Microsofts LAPS: ein
        // deaktiviertes Konto wird nicht eingeschaltet, nur sein Kennwort gewechselt). Das eigene
        // Konto wird aktiv gehalten, sein Kennwort läuft nicht ab (wir wechseln es selbst).
        if (create)
        {
            var flags = new USER_INFO_1008 { flags = UF_SCRIPT | UF_DONT_EXPIRE_PASSWD };
            NetUserSetFlags(null, account, 1008, ref flags, out _);

            // Administratoren über die SID S-1-5-32-544 — der Gruppenname ist je Sprache verschieden.
            var adminSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
            var group = adminSid.Translate(typeof(NTAccount)).Value.Split('\\').Last();
            var userSid = (SecurityIdentifier)new NTAccount(Environment.MachineName, account).Translate(typeof(SecurityIdentifier));
            var bytes = new byte[userSid.BinaryLength];
            userSid.GetBinaryForm(bytes, 0);
            var ptr = Marshal.AllocHGlobal(bytes.Length);
            try
            {
                Marshal.Copy(bytes, 0, ptr, bytes.Length);
                var m = new LOCALGROUP_MEMBERS_INFO_0 { sid = ptr };
                var g = NetLocalGroupAddMembers(null, group, 0, ref m, 1);
                if (g != 0 && g != ERROR_MEMBER_IN_ALIAS) return $"Zur Administratorgruppe hinzufügen: Fehler {g}";
            }
            finally { Marshal.FreeHGlobal(ptr); }
        }
        return "";
    }
}
