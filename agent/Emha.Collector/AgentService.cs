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

            // Credential-Rotation (Sicherheitsbericht 1.4, AP-6). Der Server bietet in der
            // Heartbeat-Antwort ein neues Credential an; das bisherige bleibt serverseitig noch
            // 48 Stunden gültig.
            //
            // Misslingt das Speichern (Datei gesperrt, Platte voll) oder geht die Antwort
            // unterwegs verloren, läuft der Agent mit dem bisherigen weiter. Der Server merkt
            // beim nächsten Heartbeat, dass immer noch das alte vorgelegt wird, und bietet ein
            // NEUES Credential an (nicht dasselbe — gespeichert ist dort nur der Hash); die Frist
            // des vorgelegten beginnt dabei von vorn. Solange dieser Dienst also überhaupt
            // sprechen kann, sperrt er sich nicht selbst aus. Wiederholt wird höchstens alle zehn
            // Minuten, damit ein dauerhaft schreibunfähiger Rechner den Server nicht zumüllt.
            //
            // Die Schleife liest das Credential zu Beginn jeder Runde neu aus der Datei — ein
            // Ergebnis, das gerade unterwegs ist, wird deshalb noch mit dem alten gemeldet, und
            // genau dafür gibt es das Überlappungsfenster.
            if (root.TryGetProperty("rotate", out var rot) && rot.ValueKind == JsonValueKind.Object &&
                rot.TryGetProperty("credential", out var nc))
            {
                var fresh = nc.GetString() ?? "";
                if (fresh.Length > 0 && fresh != credential)
                {
                    try
                    {
                        Config.SaveCredential(fresh);
                        Config.Log("Neues Credential vom Server übernommen (planmäßige Rotation).");
                    }
                    catch (Exception ex)
                    {
                        Config.Log($"Neues Credential konnte nicht gespeichert werden — das bisherige gilt weiter: {ex.Message}");
                    }
                }
            }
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

            DateTime? expiresAt = null;
            if (c.TryGetProperty("expiresAt", out var exp) &&
                DateTime.TryParse(exp.GetString(), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var parsed))
            {
                expiresAt = parsed;
            }
            if (expiresAt is { } due && due < DateTime.UtcNow)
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

            // AP-4: Zeitgrenze aus expiresAt, gedeckelt durch die Obergrenze des Typs. Ohne den
            // Deckel wäre RUN_INVENTORY 24 Stunden lang ohne Grenze; ohne expiresAt hinge ein
            // Befehl auch dann noch, wenn er serverseitig längst abgelaufen ist. Mindestens 30
            // Sekunden, damit ein knapp vor Ablauf abgeholter Befehl noch eine Chance bekommt.
            var limit = CommandRunner.LimitFor(type);
            if (expiresAt is { } deadline)
            {
                var remaining = deadline - DateTime.UtcNow;
                if (remaining < limit) limit = remaining;
            }
            if (limit < TimeSpan.FromSeconds(30)) limit = TimeSpan.FromSeconds(30);

            using var runCts = new CancellationTokenSource(limit);
            var outcome = await CommandRunner.RunAsync(type, pars, _serverUrl, runCts.Token);
            var output = outcome.Output.Length > 16000 ? outcome.Output[..16000] : outcome.Output;
            await api.SendResultAsync(credential, id, JsonSerializer.Serialize(new
            {
                resultId,
                status = outcome.Ok ? "success" : "failed",
                exitCode = outcome.ExitCode,
                output,
            }));
            // Gekürzt (Sicherheitsbericht 1.17c): bis hierher schrieb der Agent die VOLLSTÄNDIGE
            // Ausgabe ins lokale Protokoll, auch wenn der Server sie auf 16 KB kürzt und seit
            // AP-10 redigiert. Eine Ausgabe, die serverseitig bereinigt wird, soll nicht
            // ungekürzt auf dem Endgerät liegen bleiben — und 512 KB Protokoll sind schnell voll.
            var logged = outcome.Output.Length > 500 ? outcome.Output[..500] + "…" : outcome.Output;
            Config.Log($"Befehl {type} ({Short(id)}): {(outcome.Ok ? "ok" : "fehlgeschlagen")} — {logged}");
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
