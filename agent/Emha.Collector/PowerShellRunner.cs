using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Emha.Collector;

// Führt ein kleines PowerShell-Skript aus und liest dessen JSON-Ausgabe.
//
// Warum überhaupt PowerShell, wenn der Rest nativ arbeitet: für DHCP, DNS und Hyper-V gibt es
// keinen brauchbaren verwalteten Weg. Die WMI-Klassen dieser Rollen (PS_DhcpServerv4Scope und
// Verwandte) sind methodenbasierte CIM-Provider, die sich nicht wie normale Instanzen aufzählen
// lassen — eine SELECT-Abfrage darauf liefert schlicht nichts zurück. Die offiziellen Cmdlets sind
// dort der einzige verlässliche Zugang.
//
// Wichtig dabei und der Grund, warum das hier vertretbar ist: die Module DhcpServer, DnsServer und
// Hyper-V werden ZUSAMMEN MIT DER JEWEILIGEN ROLLE installiert. Sie sind also genau dann vorhanden,
// wenn es auch etwas abzufragen gibt. Das AD-Modul ist der Gegenfall — es kommt aus RSAT und fehlt
// auf normalen Servern regelmäßig; deshalb läuft das Active Directory über LDAP und nicht hierüber.
internal static class PowerShellRunner
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(120);

    public static bool ModuleAvailable(string module)
    {
        var json = Run($"@(if (Get-Module -ListAvailable -Name {module}) {{ 1 }} else {{ 0 }})");
        return json is not null && json.Value.ValueKind == JsonValueKind.Array
            && json.Value.GetArrayLength() > 0
            && json.Value[0].ValueKind == JsonValueKind.Number
            && json.Value[0].GetInt32() == 1;
    }

    // Gibt immer ein JSON-Array zurück (oder null bei einem Fehlschlag). Das @() um das Ergebnis ist
    // nicht kosmetisch: ConvertTo-Json macht aus einem einzelnen Objekt ein Objekt und aus mehreren
    // ein Array — ohne die Vereinheitlichung müsste jeder Aufrufer beide Formen behandeln.
    public static JsonElement? Run(string script) => Run(script, Timeout, out _);

    // Mit eigener Zeitgrenze und Fehlertext (Windows Update braucht für eine Suche gern mehrere
    // Minuten, für eine Installation eine Stunde). Die Ausgabe ist UTF-8 — ohne die erste Zeile
    // käme sie in der OEM-Codepage, und jeder Umlaut in einem Update-Titel wäre verstümmelt.
    // env (optional): Werte, die das Skript als $env:NAME liest — für Daten vom Gerät oder Server, die nie als
    // Text ins Skript gehören (LocalUserTools.ExpirePassword, Review Agent-Paket B Nr. 2).
    public static JsonElement? Run(string script, TimeSpan timeout, out string error, CancellationToken ct = default, IReadOnlyDictionary<string, string>? env = null)
    {
        error = "";
        var wrapped =
            "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;" +
            "$ErrorActionPreference='Stop';" +
            "$ProgressPreference='SilentlyContinue';" +
            "try {" +
            $"  $result = @({script});" +
            "  ConvertTo-Json -InputObject $result -Depth 6 -Compress" +
            "} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }";

        var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(wrapped));

        var psi = new ProcessStartInfo
        {
            FileName = "powershell.exe",
            // -NoProfile ist Pflicht: ein Profilskript auf dem Zielsystem kann beliebigen Text auf
            // stdout schreiben und damit die JSON-Ausgabe unbrauchbar machen.
            Arguments = $"-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {encoded}",
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        if (env is not null)
            foreach (var kv in env) psi.Environment[kv.Key] = kv.Value;

        try
        {
            using var proc = Process.Start(psi);
            ProcessJobs.Track(proc);   // 2.7: CANCEL_COMMAND beendet den ganzen Baum
            if (proc is null) { error = "powershell.exe ließ sich nicht starten"; return null; }

            var stdout = proc.StandardOutput.ReadToEndAsync();
            var stderr = proc.StandardError.ReadToEndAsync();

            var deadline = DateTime.UtcNow + timeout;
            while (!proc.WaitForExit(500))
            {
                if (DateTime.UtcNow > deadline || ct.IsCancellationRequested)
                {
                    try { proc.Kill(entireProcessTree: true); } catch { }
                    error = ct.IsCancellationRequested ? "abgebrochen" : $"Zeitgrenze {timeout.TotalSeconds:0} s erreicht";
                    return null;
                }
            }

            var text = stdout.GetAwaiter().GetResult().Trim();
            var err = stderr.GetAwaiter().GetResult().Trim();
            if (proc.ExitCode != 0 || text.Length == 0)
            {
                error = err.Length > 0 ? (err.Length > 2000 ? err[..2000] : err) : $"Exitcode {proc.ExitCode}";
                return null;
            }

            using var doc = JsonDocument.Parse(text);
            return doc.RootElement.Clone();
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return null;
        }
    }

    public static string Str(JsonElement o, string name)
    {
        if (o.ValueKind != JsonValueKind.Object || !o.TryGetProperty(name, out var v)) return "";
        return v.ValueKind switch
        {
            JsonValueKind.String => v.GetString()?.Trim() ?? "",
            JsonValueKind.Number => v.ToString(),
            JsonValueKind.True => "true",
            JsonValueKind.False => "false",
            _ => "",
        };
    }

    public static IEnumerable<string> StrList(JsonElement o, string name)
    {
        if (o.ValueKind != JsonValueKind.Object || !o.TryGetProperty(name, out var v)) yield break;
        if (v.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in v.EnumerateArray())
            {
                var s = item.ValueKind == JsonValueKind.String ? item.GetString() : item.ToString();
                if (!string.IsNullOrWhiteSpace(s)) yield return s.Trim();
            }
        }
        else if (v.ValueKind == JsonValueKind.String)
        {
            var s = v.GetString();
            if (!string.IsNullOrWhiteSpace(s)) yield return s.Trim();
        }
    }

    public static double? Num(JsonElement o, string name)
    {
        if (o.ValueKind != JsonValueKind.Object || !o.TryGetProperty(name, out var v)) return null;
        return v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d) ? d : null;
    }
}
