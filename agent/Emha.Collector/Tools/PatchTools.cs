using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Emha.Collector.Tools;

// Windows Update (Masterplan Kap. 22, 90–94): suchen und installieren über die Windows Update
// Agent API — die Pakete kommen weiter von Microsoft (bzw. dem WSUS, auf den das Gerät zeigt).
// EMHA steuert nur: was, wann, und was danach mit dem Neustart passiert.
//
// Über PowerShell statt direkt per COM aus C#: die WUA-Schnittstellen sind späte Bindung (IDispatch),
// und "dynamic" überlebt das Trimmen der EXE nicht zuverlässig. PowerShell spricht dieselbe
// COM-Schnittstelle ohne diesen Umweg; die Ausgabe ist JSON.
[SupportedOSPlatform("windows")]
internal static class PatchTools
{
    private static readonly Regex UpdateId = new("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", RegexOptions.Compiled);

    private const string ScanScript = @"
$s = New-Object -ComObject Microsoft.Update.Session
$s.ClientApplicationID = 'EMHA Agent'
$searcher = $s.CreateUpdateSearcher()
$r = $searcher.Search('IsInstalled=0 and IsHidden=0')
foreach ($u in $r.Updates) {
  [pscustomobject]@{
    id = $u.Identity.UpdateID
    rev = $u.Identity.RevisionNumber
    title = $u.Title
    kb = (@($u.KBArticleIDs) -join ',')
    severity = [string]$u.MsrcSeverity
    categories = @($u.Categories | ForEach-Object { $_.Name })
    type = [int]$u.Type
    sizeMb = [math]::Round($u.MaxDownloadSize / 1MB, 1)
    reboot = [int]$u.InstallationBehavior.RebootBehavior
    released = $u.LastDeploymentChangeTime.ToString('o')
    downloaded = [bool]$u.IsDownloaded
  }
}";

    public static CommandRunner.Outcome Scan(CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var json = PowerShellRunner.Run(ScanScript, TimeSpan.FromMinutes(25), out var error, ct);
        if (json is null) return new(false, 1, $"Suche nach Updates fehlgeschlagen: {Friendly(error)}");
        var count = json.Value.ValueKind == JsonValueKind.Array ? json.Value.GetArrayLength() : 0;
        var pending = Collectors.MetricsCollector.PendingRebootQuick();
        return new(true, 0, $"{count} ausstehende Updates ({sw.Elapsed.TotalSeconds:0} s){(pending ? ", Neustart ausstehend" : "")}",
            new { updates = json.Value, pendingReboot = pending, scannedAt = DateTime.UtcNow.ToString("o") });
    }

    // Installiert genau die übergebenen Updates. reboot: never | window | notify | force_after_deadline
    // (Richtlinie rebootPolicy, Kap. 94).
    public static CommandRunner.Outcome Install(JsonElement pars, CancellationToken ct)
    {
        var ids = new List<string>();
        if (pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty("updateIds", out var arr) && arr.ValueKind == JsonValueKind.Array)
            foreach (var e in arr.EnumerateArray())
                if (e.ValueKind == JsonValueKind.String && UpdateId.IsMatch(e.GetString() ?? "")) ids.Add(e.GetString()!);
        if (ids.Count == 0) return new(false, 2, "Keine gültigen Update-IDs");

        // Die IDs sind geprüfte GUIDs — sie dürfen in den Skripttext.
        var list = string.Join(",", ids.Select(i => $"'{i}'"));
        var script = $@"
$want = @({list})
$s = New-Object -ComObject Microsoft.Update.Session
$s.ClientApplicationID = 'EMHA Agent'
$r = $s.CreateUpdateSearcher().Search('IsInstalled=0 and IsHidden=0')
$coll = New-Object -ComObject Microsoft.Update.UpdateColl
foreach ($u in $r.Updates) {{
  if ($want -contains $u.Identity.UpdateID) {{
    if (-not $u.EulaAccepted) {{ $u.AcceptEula() }}
    [void]$coll.Add($u)
  }}
}}
if ($coll.Count -eq 0) {{ [pscustomobject]@{{ installed = @(); rebootRequired = $false; note = 'nichts mehr zu installieren' }}; return }}
$dl = $s.CreateUpdateDownloader(); $dl.Updates = $coll; [void]$dl.Download()
$inst = $s.CreateUpdateInstaller(); $inst.Updates = $coll
$res = $inst.Install()
$out = @()
for ($i = 0; $i -lt $coll.Count; $i++) {{
  $ur = $res.GetUpdateResult($i)
  $out += [pscustomobject]@{{ id = $coll.Item($i).Identity.UpdateID; title = $coll.Item($i).Title; resultCode = [int]$ur.ResultCode; hresult = [int]$ur.HResult; rebootRequired = [bool]$ur.RebootRequired }}
}}
[pscustomobject]@{{ installed = $out; rebootRequired = [bool]$res.RebootRequired; resultCode = [int]$res.ResultCode }}";

        var json = PowerShellRunner.Run(script, TimeSpan.FromHours(3), out var error, ct);
        if (json is null) return new(false, 1, $"Installation fehlgeschlagen: {Friendly(error)}");
        var root = json.Value.ValueKind == JsonValueKind.Array && json.Value.GetArrayLength() > 0 ? json.Value[0] : json.Value;
        var reboot = root.TryGetProperty("rebootRequired", out var rr) && rr.ValueKind == JsonValueKind.True;
        var ok = 0; var failed = 0;
        if (root.TryGetProperty("installed", out var inst) && inst.ValueKind == JsonValueKind.Array)
            foreach (var u in inst.EnumerateArray())
            {
                var code = u.TryGetProperty("resultCode", out var rc) && rc.TryGetInt32(out var c) ? c : 0;
                if (code is 2 or 3) ok++; else failed++;
            }

        var rebootNote = reboot ? HandleReboot(pars) : "";
        var text = $"{ok} installiert, {failed} fehlgeschlagen{(reboot ? ", Neustart nötig" : "")}{rebootNote}";
        return new(failed == 0, failed == 0 ? 0 : 1, text, new { result = root, rebootRequired = reboot });
    }

    // Kap. 94: Neustart ist ein eigenes Richtlinienthema. Der Server schickt die Richtlinie mit dem
    // Befehl mit; hier wird sie umgesetzt.
    private static string HandleReboot(JsonElement pars)
    {
        var policy = CommandRunner.Str(pars, "reboot");
        var deadlineHours = CommandRunner.Int(pars, "deadlineHours") ?? 72;
        var since = RebootPendingSince();
        switch (policy)
        {
            case "window":
                StartShutdown(300, "Neustart nach Windows-Updates im Wartungsfenster (EMHA). Bitte Arbeit speichern.");
                return " — Neustart in 5 Minuten";
            case "force_after_deadline":
                if (DateTime.UtcNow - since >= TimeSpan.FromHours(deadlineHours))
                {
                    StartShutdown(600, "Die Frist für den Neustart nach Windows-Updates ist abgelaufen. Neustart in 10 Minuten (EMHA).");
                    return " — Frist abgelaufen, Neustart in 10 Minuten";
                }
                Notify($"Nach Windows-Updates ist ein Neustart nötig. Spätestens in {Math.Max(1, deadlineHours - (int)(DateTime.UtcNow - since).TotalHours)} Stunden startet der Rechner selbst neu.");
                return " — Benutzer benachrichtigt, Frist läuft";
            case "notify":
                Notify("Nach Windows-Updates ist ein Neustart nötig. Bitte bei Gelegenheit neu starten.");
                return " — Benutzer benachrichtigt";
            default:
                return " — kein automatischer Neustart (Richtlinie)";
        }
    }

    // Seit wann steht der Neustart aus? Merkt sich den ersten Zeitpunkt in der Datenablage, damit die
    // Frist über mehrere Installationsläufe hinweg zählt und nicht jedes Mal von vorn beginnt.
    private static DateTime RebootPendingSince()
    {
        var file = Path.Combine(Config.DataDir, "reboot-pending-since.txt");
        try
        {
            if (File.Exists(file) && DateTime.TryParse(File.ReadAllText(file).Trim(), null, System.Globalization.DateTimeStyles.RoundtripKind, out var t))
                return t.ToUniversalTime();
            Config.EnsureDataDir();
            File.WriteAllText(file, DateTime.UtcNow.ToString("o"));
        }
        catch { }
        return DateTime.UtcNow;
    }

    // Nach einem Neustart ist die Frist erledigt (Aufruf beim Dienststart).
    public static void ClearRebootMarkerIfBooted()
    {
        try
        {
            var file = Path.Combine(Config.DataDir, "reboot-pending-since.txt");
            if (File.Exists(file) && !Collectors.MetricsCollector.PendingRebootQuick()) File.Delete(file);
        }
        catch { }
    }

    private static void StartShutdown(int seconds, string message)
    {
        var psi = new ProcessStartInfo("shutdown.exe") { UseShellExecute = false, CreateNoWindow = true };
        foreach (var a in new[] { "/r", "/t", seconds.ToString(), "/c", message }) psi.ArgumentList.Add(a);
        try { using var p = Process.Start(psi); p?.WaitForExit(10000); } catch { }
    }

    // Eine Nachricht an alle angemeldeten Sitzungen (msg.exe gibt es auf Pro/Enterprise/Server).
    private static void Notify(string message)
    {
        var psi = new ProcessStartInfo("msg.exe") { UseShellExecute = false, CreateNoWindow = true };
        foreach (var a in new[] { "*", "/TIME:3600", message }) psi.ArgumentList.Add(a);
        try { using var p = Process.Start(psi); p?.WaitForExit(10000); } catch { }
    }

    // Die häufigsten HRESULTs der Update-API in lesbar — der Rest bleibt als Zahl stehen.
    private static string Friendly(string error)
    {
        if (error.Contains("0x8024402C", StringComparison.OrdinalIgnoreCase)) return "Updateserver nicht erreichbar (0x8024402C)";
        if (error.Contains("0x80240024", StringComparison.OrdinalIgnoreCase)) return "keine Updates gefunden (0x80240024)";
        if (error.Contains("0x8024001E", StringComparison.OrdinalIgnoreCase)) return "Dienst wird gerade beendet (0x8024001E)";
        return error.Length > 0 ? error : "unbekannter Fehler";
    }
}
