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

    // Obergrenze je Typ (Sicherheitsbericht 1.13, AP-4).
    //
    // expiresAt taugt allein nicht als Zeitgrenze: RUN_INVENTORY läuft 24 Stunden lang nicht ab,
    // und ein Inventarlauf, der sich an einem Domain Controller festbeißt, hielte so lange die
    // gesamte Dienstschleife an — keine Heartbeats, keine Messwerte, keine Befehle. Nach außen
    // sieht das aus wie ein toter Agent.
    //
    // Die Grenzen sind großzügig: ein vollständiges Inventar eines großen DC braucht Minuten, nicht
    // Stunden. Wer sie reißt, hängt.
    public static TimeSpan LimitFor(string type) => type switch
    {
        "RUN_INVENTORY"   => TimeSpan.FromMinutes(30),
        "RUN_METRICS"     => TimeSpan.FromMinutes(5),
        "RESTART_SERVICE" => TimeSpan.FromMinutes(5),   // 2 x 60 s Warten plus Luft
        "REBOOT"          => TimeSpan.FromMinutes(2),
        _                 => TimeSpan.FromMinutes(5),
    };

    // Umhüllt die eigentliche Ausführung mit der Zeitgrenze. Der Lauf selbst wird dabei NICHT
    // abgeschossen — eine halb durchgelaufene WMI-Abfrage mitten im Prozess abzubrechen ist auf
    // Windows nicht verlässlich möglich. Erreicht wird das, worauf es ankommt: die Schleife ist
    // wieder frei, der Server bekommt ein Ergebnis, und der Befehl bleibt nicht ewig 'running'
    // (serverseitig fängt ihn zusätzlich die Karenz aus command-state.js ab).
    public static async Task<Outcome> RunAsync(string type, JsonElement pars, string serverUrl, CancellationToken ct = default)
    {
        var work = ExecuteAsync(type, pars, serverUrl, ct);
        try
        {
            var finished = await Task.WhenAny(work, Task.Delay(Timeout.InfiniteTimeSpan, ct));
            if (finished == work) return await work;
        }
        catch (OperationCanceledException)
        {
            // Task.Delay wirft beim Abbruch — das ist der erwartete Weg hier, kein Fehler.
        }
        // Damit ein spaeter doch noch scheiternder Lauf den Prozess nicht ueber eine unbeobachtete
        // Ausnahme mitnimmt.
        _ = work.ContinueWith(t => { _ = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
        Config.Log($"Befehl {type}: Zeitgrenze erreicht, Ausfuehrung laeuft im Hintergrund weiter");
        return new Outcome(false, 4, "Zeitgrenze erreicht — der Befehl wurde als fehlgeschlagen gemeldet");
    }

    private static async Task<Outcome> ExecuteAsync(string type, JsonElement pars, string serverUrl, CancellationToken ct)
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
                    // Zwischen Stoppen und Starten: ist die Zeit abgelaufen, den Dienst NICHT mehr
                    // anfassen — sonst steht am Ende womoeglich ein halb gestarteter Dienst, ueber
                    // den niemand mehr etwas erfaehrt.
                    ct.ThrowIfCancellationRequested();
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
        catch (OperationCanceledException)
        {
            return new Outcome(false, 4, "Zeitgrenze erreicht — Ausfuehrung abgebrochen");
        }
        catch (Exception ex)
        {
            return new Outcome(false, 1, ex.Message);
        }
    }
}
