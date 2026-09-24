using System.Runtime.Versioning;
using Microsoft.Win32;

namespace Emha.Collector.Tools;

// Treiber- und Funktionsupdates (seit 2.6, Masterplan Kap. 90/91). Windows Update richtet sich
// nach den Gruppenrichtlinien-Werten unter HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate;
// der Agent setzt sie nach der EMHA-Richtlinie:
//
//   driverUpdates  "block"   ExcludeWUDriversInQualityUpdate = 1 (keine Treiber/Firmware über WU)
//                  sonst     Wert entfernen (Treiber erscheinen in der Update-Liste und brauchen
//                            eine Freigabe bzw. werden bei "auto" mit freigegeben)
//   featureUpdates "pin"     auf der installierten Windows-Version bleiben (TargetReleaseVersion)
//                  "target"  auf featureTarget (z. B. 25H2) — Windows bietet genau dieses
//                            Funktionsupdate an, es erscheint dann in der Liste und braucht eine Freigabe
//                  "allow"   keine Vorgabe (Werte entfernen)
//
// Nur, wenn EMHA Windows Update verwaltet (patchMode nicht "off"). Entfernt werden ausschließlich
// Werte, die der Agent selbst gesetzt hat (Merker in der Datenablage) — eine GPO oder Intune-
// Vorgabe, die schon vorher da war, bleibt unangetastet.
[SupportedOSPlatform("windows")]
internal static class UpdatePolicy
{
    private const string KeyPath = @"SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate";
    private static string MarkerFile => Path.Combine(Config.DataDir, "wu-policy.txt");
    private static string _applied = "";

    public static void Apply()
    {
        var mode = Policy.Text("patchMode");
        var drivers = Policy.Text("driverUpdates");
        var feature = Policy.Text("featureUpdates");
        var target = Policy.Text("featureTarget");
        var wanted = $"{mode}|{drivers}|{feature}|{target}";
        if (wanted == _applied) return;
        try
        {
            var owned = File.Exists(MarkerFile) ? File.ReadAllLines(MarkerFile).ToHashSet() : new HashSet<string>();
            using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
            using var key = hklm.CreateSubKey(KeyPath, true);
            void Set(string name, object value, RegistryValueKind kind)
            {
                // Fremder Wert (nicht von uns, schon vorhanden) → nicht überschreiben.
                if (!owned.Contains(name) && key.GetValue(name) is not null) return;
                key.SetValue(name, value, kind);
                owned.Add(name);
            }
            void Remove(string name)
            {
                if (!owned.Contains(name)) return;
                key.DeleteValue(name, false);
                owned.Remove(name);
            }

            var managed = mode is "scan" or "approve" or "auto";
            if (managed && drivers == "block") Set("ExcludeWUDriversInQualityUpdate", 1, RegistryValueKind.DWord);
            else Remove("ExcludeWUDriversInQualityUpdate");

            var (product, current) = CurrentRelease();
            var release = feature == "target" && System.Text.RegularExpressions.Regex.IsMatch(target, "^[0-9]{2}H[12]$") ? target
                : feature == "pin" ? current : "";
            if (managed && release.Length > 0 && product.Length > 0)
            {
                Set("TargetReleaseVersion", 1, RegistryValueKind.DWord);
                Set("ProductVersion", product, RegistryValueKind.String);
                Set("TargetReleaseVersionInfo", release, RegistryValueKind.String);
            }
            else
            {
                Remove("TargetReleaseVersion");
                Remove("ProductVersion");
                Remove("TargetReleaseVersionInfo");
            }
            Config.EnsureDataDir();
            File.WriteAllLines(MarkerFile, owned);
            _applied = wanted;
        }
        catch (Exception ex)
        {
            Config.Log($"Update-Richtlinie nicht gesetzt: {ex.Message}");
        }
    }

    // "Windows 11"/"Windows 10" und die installierte Version (24H2 …). Windows 11 meldet sich im
    // ProductName der Registry noch als "Windows 10" — entscheidend ist die Build-Nummer.
    private static (string Product, string Release) CurrentRelease()
    {
        using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        using var cv = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
        if (cv is null) return ("", "");
        var type = cv.GetValue("InstallationType") as string ?? "";
        if (!type.Equals("Client", StringComparison.OrdinalIgnoreCase)) return ("", "");   // Server: keine Funktionsupdates über WU
        var build = int.TryParse(cv.GetValue("CurrentBuildNumber") as string, out var b) ? b : 0;
        var release = cv.GetValue("DisplayVersion") as string ?? "";
        return (build >= 22000 ? "Windows 11" : "Windows 10", release);
    }
}
