using System.Runtime.Versioning;
using System.ServiceProcess;
using System.Text.Json;
using Emha.Collector.Collectors;

namespace Emha.Collector;

// Der Dienst „EMHA Agent" (Masterplan Kap. 5, 9, 101, 102, 129).
//
// Bis Version 1.x lief der Collector ausschließlich als geplante Aufgabe: alle fünf Minuten ein
// Prozessstart, Messwerte senden, Prozessende. Das reicht für Messwerte, aber nicht für Befehle —
// ein Befehl, der bis zu fünf Minuten liegen bleibt, fühlt sich nicht wie Fernwartung an. Deshalb
// jetzt eine Schleife, die dauerhaft läuft:
//
//   Heartbeat   alle 60 s ± 25 %    "ich lebe, so geht es mir, welche Version bin ich"
//   Befehle     alle 20 s ± 25 %    abholen, ausführen, Ergebnis melden
//   Messwerte   alle 5 min ± 10 %   wie bisher
//   Inventar    täglich um 03:xx    wie bisher, Minute aus dem Rechnernamen
//
// Der Jitter (Kap. 102) verhindert, dass 3000 Geräte nach einem gemeinsamen Neustart im Gleichtakt
// senden. Die Intervalle kommen vom Server (Heartbeat-Antwort) und lassen sich dort später je
// Policy ändern, ohne den Agent anzufassen.
//
// Was hier NICHT passiert: irgendetwas ausführen, das nicht in CommandRunner.cs steht. Und ein
// Befehl wird genau einmal ausgeführt — die Liste der erledigten IDs liegt auf der Platte, damit
// auch ein Neustart des Dienstes mitten in der Ausführung keine Wiederholung auslöst (Kap. 129).
[SupportedOSPlatform("windows")]
internal sealed class AgentLoop
{
    private readonly string _serverUrl;
    private readonly Random _rnd = new();
    private int _heartbeatSec = 60, _pollSec = 20, _metricsSec = 300;
    private DateTime _nextHeartbeat = DateTime.MinValue, _nextPoll = DateTime.MinValue, _nextMetrics = DateTime.MinValue;
    private DateTime _nextInventory;
    private readonly HashSet<string> _done;
    private bool _quarantined;
    private string _announcedUpdate = "";

    public AgentLoop(string serverUrl)
    {
        _serverUrl = serverUrl;
        _nextInventory = NextDaily();
        _done = Config.LoadCommandHistory();
    }

    public async Task RunAsync(CancellationToken ct)
    {
        Config.Log($"Dienst gestartet (Version {Program.Version}, Server {(_serverUrl.Length > 0 ? _serverUrl : "FEHLT")})");
        if (_serverUrl.Length == 0)
        {
            Config.WriteStatus(false, "Keine Serveradresse in der Registry");
            await Delay(Timeout.InfiniteTimeSpan, ct);
            return;
        }
        var api = new ApiClient(_serverUrl);

        while (!ct.IsCancellationRequested)
        {
            var credential = Config.LoadCredential();
            if (credential.Length == 0)
            {
                // Noch nicht registriert (oder Credential nach Server-Restore ungültig). Nicht
                // hämmern — einmal pro Minute nachsehen, ob --setup inzwischen gelaufen ist.
                Config.WriteStatus(false, "Nicht registriert");
                await Delay(TimeSpan.FromMinutes(1), ct);
                continue;
            }

            var now = DateTime.UtcNow;
            try
            {
                if (now >= _nextHeartbeat)
                {
                    await HeartbeatAsync(api, credential);
                    _nextHeartbeat = now.AddSeconds(Jitter(_heartbeatSec, 0.25));
                }
                if (now >= _nextPoll)
                {
                    if (!_quarantined) await PollAsync(api, credential);
                    _nextPoll = now.AddSeconds(Jitter(_pollSec, 0.25));
                }
                if (now >= _nextMetrics)
                {
                    await Modes.SendMetricsAsync(_serverUrl);
                    _nextMetrics = now.AddSeconds(Jitter(_metricsSec, 0.10));
                }
                if (now >= _nextInventory)
                {
                    await Modes.UploadInventoryAsync(Program.CollectAll(Program.Options.Parse(new[] { "--quiet" })), _serverUrl);
                    _nextInventory = NextDaily();
                }
            }
            catch (Exception ex)
            {
                // Eine Runde scheitert, die nächste läuft. Der Dienst stirbt nicht an einem
                // Netzfehler oder einem einzelnen kaputten Befehl.
                Config.Log($"Dienst: {ex.Message}");
            }

            await Delay(TimeSpan.FromSeconds(5), ct);
        }
        Config.Log("Dienst beendet");
    }

    private static async Task Delay(TimeSpan span, CancellationToken ct)
    {
        try { await Task.Delay(span, ct); } catch (OperationCanceledException) { }
    }

    private double Jitter(int baseSec, double fraction) =>
        baseSec * (1 + (_rnd.NextDouble() * 2 - 1) * fraction);

    // 03:00 plus eine Minute aus dem Rechnernamen — derselbe Versatz wie bei der geplanten
    // Aufgabe, damit ein Umstieg auf den Dienst die Nachtlast nicht verschiebt.
    private static DateTime NextDaily()
    {
        var minute = Math.Abs(Environment.MachineName.GetHashCode()) % 60;
        var local = DateTime.Now.Date.AddHours(3).AddMinutes(minute);
        if (local <= DateTime.Now) local = local.AddDays(1);
        return local.ToUniversalTime();
    }

    private async Task HeartbeatAsync(ApiClient api, string credential)
    {
        var body = JsonSerializer.Serialize(new
        {
            agentVersion = Program.Version,
            state = MetricsCollector.PendingRebootQuick() ? "pending_reboot" : "ok",
            serviceMode = true,
        });
        var r = await api.HeartbeatAsync(credential, body);
        if (!r.Ok)
        {
            Config.WriteStatus(false, ApiClient.Describe(r));
            return;
        }
        try
        {
            using var doc = JsonDocument.Parse(r.Body);
            var root = doc.RootElement;
            if (root.TryGetProperty("intervals", out var iv))
            {
                _heartbeatSec = Clamp(iv, "heartbeatSeconds", 60, 15, 600);
                _pollSec = Clamp(iv, "pollSeconds", 20, 5, 300);
                _metricsSec = Clamp(iv, "metricsSeconds", 300, 60, 3600);
            }
            _quarantined = root.TryGetProperty("quarantined", out var q) && q.ValueKind == JsonValueKind.True;
            var version = root.TryGetProperty("versionStatus", out var v) ? v.GetString() ?? "" : "";
            // Update nur melden (Kap. 96–98, Stufe 1). Installiert wird erst, wenn die MSI signiert
            // ist und der Agent die Signatur prüfen kann (Kap. 155.6).
            var updateText = "";
            if (root.TryGetProperty("update", out var up) && up.ValueKind == JsonValueKind.Object &&
                up.TryGetProperty("version", out var uv))
            {
                var newVersion = uv.GetString() ?? "";
                if (newVersion.Length > 0 && newVersion != _announcedUpdate)
                {
                    _announcedUpdate = newVersion;
                    Config.Log($"Update verfügbar: {newVersion} (installiert {Program.Version}) — Installation folgt nach Code-Signing");
                }
                updateText = $" — Update {newVersion} verfügbar";
            }
            Config.WriteStatus(true, (_quarantined ? "Verbunden (Quarantäne)" : version == "unsupported" ? "Verbunden — Version nicht mehr unterstützt" : "Verbunden") + updateText);
        }
        catch (Exception ex)
        {
            Config.Log($"Heartbeat-Antwort nicht lesbar: {ex.Message}");
        }
    }

    private static int Clamp(JsonElement obj, string name, int fallback, int min, int max)
    {
        if (!obj.TryGetProperty(name, out var el) || !el.TryGetInt32(out var value)) return fallback;
        return Math.Clamp(value, min, max);
    }

    private async Task PollAsync(ApiClient api, string credential)
    {
        var r = await api.PollCommandsAsync(credential);
        if (!r.Ok) return;
        using var doc = JsonDocument.Parse(r.Body);
        if (!doc.RootElement.TryGetProperty("commands", out var list)) return;

        foreach (var c in list.EnumerateArray())
        {
            var id = c.TryGetProperty("id", out var idEl) ? idEl.GetString() ?? "" : "";
            if (id.Length == 0 || _done.Contains(id)) continue;                          // Kap. 129: nie zweimal

            if (c.TryGetProperty("expiresAt", out var exp) &&
                DateTime.TryParse(exp.GetString(), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var expiresAt) &&
                expiresAt < DateTime.UtcNow)
            {
                continue;                                                                  // Kap. 128: abgelaufen → nicht ausführen
            }

            // VOR der Ausführung als erledigt merken. Stirbt der Prozess mittendrin, wird der
            // Befehl beim Neustart nicht wiederholt — lieber ein verlorener Neustart als zwei.
            _done.Add(id);
            Config.SaveCommandHistory(_done);

            var type = c.TryGetProperty("type", out var t) ? t.GetString() ?? "" : "";
            var pars = c.TryGetProperty("params", out var p) ? p : default;
            var resultId = Guid.NewGuid().ToString("N");

            await api.SendResultAsync(credential, id, JsonSerializer.Serialize(new { resultId, status = "running" }));
            Config.Log($"Befehl {type} ({Short(id)}) gestartet");

            var outcome = await CommandRunner.RunAsync(type, pars, _serverUrl);
            var output = outcome.Output.Length > 16000 ? outcome.Output[..16000] : outcome.Output;
            await api.SendResultAsync(credential, id, JsonSerializer.Serialize(new
            {
                resultId,
                status = outcome.Ok ? "success" : "failed",
                exitCode = outcome.ExitCode,
                output,
            }));
            Config.Log($"Befehl {type} ({Short(id)}): {(outcome.Ok ? "ok" : "fehlgeschlagen")} — {outcome.Output}");
        }
    }

    private static string Short(string id) => id.Length > 8 ? id[..8] : id;
}

// Die Hülle, die der Dienststeuerung antwortet. OnStart darf nicht blockieren, deshalb läuft die
// Schleife in einer eigenen Task; OnStop bricht sie ab und wartet kurz auf ein sauberes Ende.
[SupportedOSPlatform("windows")]
internal sealed class AgentServiceHost : ServiceBase
{
    private readonly string _serverUrl;
    private readonly CancellationTokenSource _cts = new();
    private Task? _loop;

    public AgentServiceHost(string serverUrl)
    {
        _serverUrl = serverUrl;
        ServiceName = ServiceInstaller.Name;
        CanStop = true;
        CanShutdown = true;
    }

    protected override void OnStart(string[] args)
    {
        _loop = Task.Run(() => new AgentLoop(_serverUrl).RunAsync(_cts.Token));
    }

    protected override void OnStop()
    {
        _cts.Cancel();
        try { _loop?.Wait(TimeSpan.FromSeconds(20)); } catch { }
    }

    protected override void OnShutdown() => OnStop();

    // Aus dem Dienststeuerungs-Manager gestartet (sc start / Autostart).
    public static int RunAsService(string serverUrl)
    {
        ServiceBase.Run(new AgentServiceHost(serverUrl));
        return 0;
    }

    // Dieselbe Schleife im Vordergrund — zum Zusehen beim Einrichten und zum Testen.
    public static async Task<int> RunInConsoleAsync(string serverUrl)
    {
        Console.WriteLine($"EMHA Agent {Program.Version} — Dienstschleife im Vordergrund. Strg+C beendet.");
        using var cts = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };
        await new AgentLoop(serverUrl).RunAsync(cts.Token);
        return 0;
    }
}
