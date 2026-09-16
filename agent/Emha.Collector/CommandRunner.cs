using System.Diagnostics;
using System.Runtime.Versioning;
using System.ServiceProcess;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Emha.Collector;

// Führt Befehle aus der Warteschlange aus (Masterplan Kap. 19, erste Stufe).
//
// Die Liste hier ist absichtlich dieselbe wie in doku/command-state.js — und genauso kurz. Es gibt
// keinen generischen Pfad ("führe diese Zeichenkette aus"): ein Typ, der hier nicht steht, wird mit
// "failed" beantwortet, egal was der Server schickt. Damit kann ein kompromittierter Server oder
// ein gestohlenes Techniker-Konto über diesen Weg genau vier Dinge tun, und keines davon führt
// fremden Code aus.
[SupportedOSPlatform("windows")]
internal static class CommandRunner
{
    public sealed record Outcome(bool Ok, int ExitCode, string Output);

    // Windows-Dienstnamen: dieselbe Regel wie serverseitig. Der Name geht an den Dienstmanager,
    // nie an eine Shell — die Prüfung ist trotzdem hier, weil der Server nicht der einzige
    // denkbare Absender ist.
    private static readonly Regex ServiceName = new(@"^[A-Za-z0-9_.\-]{1,80}$", RegexOptions.Compiled);

    public static async Task<Outcome> RunAsync(string type, JsonElement pars, string serverUrl)
    {
        try
        {
            switch (type)
            {
                case "RUN_METRICS":
                {
                    var code = await Modes.SendMetricsAsync(serverUrl);
                    return new Outcome(code == 0, code, code == 0 ? "Messwerte gesendet" : $"Messwerte: Exitcode {code}");
                }
                case "RUN_INVENTORY":
                {
                    var export = Program.CollectAll(Program.Options.Parse(new[] { "--quiet" }));
                    var code = await Modes.UploadInventoryAsync(export, serverUrl);
                    return new Outcome(code == 0, code, code == 0 ? "Inventar gesendet" : $"Inventar: Exitcode {code}");
                }
                case "RESTART_SERVICE":
                {
                    var name = pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty("service", out var s)
                        ? s.GetString() ?? "" : "";
                    if (!ServiceName.IsMatch(name)) return new Outcome(false, 2, "Ungültiger Dienstname");
                    if (string.Equals(name, ServiceInstaller.Name, StringComparison.OrdinalIgnoreCase))
                        return new Outcome(false, 2, "Der Agent startet sich nicht selbst neu");
                    using var sc = new ServiceController(name);
                    var wait = TimeSpan.FromSeconds(60);
                    if (sc.Status is ServiceControllerStatus.Running or ServiceControllerStatus.StartPending)
                    {
                        sc.Stop();
                        sc.WaitForStatus(ServiceControllerStatus.Stopped, wait);
                    }
                    sc.Start();
                    sc.WaitForStatus(ServiceControllerStatus.Running, wait);
                    return new Outcome(true, 0, $"{name} neu gestartet");
                }
                case "REBOOT":
                {
                    // Erst das Ergebnis melden lassen (der Aufrufer schickt "success" sofort nach
                    // dieser Rückgabe), dann neu starten — 30 Sekunden Vorlauf reichen dafür und
                    // geben einem angemeldeten Benutzer die Meldung zu lesen.
                    var psi = new ProcessStartInfo("shutdown.exe", "/r /t 30 /c \"Neustart durch EMHA\"")
                    {
                        UseShellExecute = false, CreateNoWindow = true,
                    };
                    using var proc = Process.Start(psi);
                    proc?.WaitForExit(10000);
                    var ok = proc is { ExitCode: 0 };
                    return new Outcome(ok, proc?.ExitCode ?? 1, ok ? "Neustart in 30 s eingeleitet" : "shutdown.exe fehlgeschlagen");
                }
                default:
                    return new Outcome(false, 3, $"Unbekannter Befehlstyp {type}");
            }
        }
        catch (Exception ex)
        {
            return new Outcome(false, 1, ex.Message);
        }
    }
}
