using System.Runtime.Versioning;
using System.ServiceProcess;
using System.Text.Json;
using Emha.Collector.Collectors;
using Emha.Collector.Core;

namespace Emha.Collector;

// Der Dienst „EMHA Agent" (Masterplan Kap. 5, 9, 101, 102, 129).
//
// Bis Version 1.x lief der Collector ausschließlich als geplante Aufgabe: alle fünf Minuten ein
// Prozessstart, Messwerte senden, Prozessende. Das reicht für Messwerte, aber nicht für Befehle —
// ein Befehl, der bis zu fünf Minuten liegen bleibt, fühlt sich nicht wie Fernwartung an. Deshalb
// jetzt eine Schleife, die dauerhaft läuft:
//
//   Heartbeat   alle 60 s ± 25 %    "ich lebe, so geht es mir, welche Version bin ich"
//   Befehle     Long-Poll (seit 2.1) der Server hält die Anfrage bis zu 25 s offen und antwortet,
//                                   sobald ein Befehl anliegt; eigene Schleife, zwei Spuren
//                                   (Werkzeuge parallel, Jobs nacheinander)
//   Messwerte   alle 5 min ± 10 %   wie bisher
//   Inventar    täglich um 03:xx    wie bisher, Minute aus dem Rechnernamen
//
// Der Jitter (Kap. 102) verhindert, dass 3000 Geräte nach einem gemeinsamen Neustart im Gleichtakt
// senden. Die Intervalle kommen vom Server (Heartbeat-Antwort, aus der effektiven Richtlinie).
//
// Seit 2.7 „Betriebsfestigkeit" (Tiefen-Audit A8, P1-8):
//   - Registrierung nachholen, solange ein Token da ist (Modes.RetryEnrollmentAsync)
//   - Postausgang für Ergebnisse, 429/503 mit Retry-After halten an statt zu verwerfen (Spool)
//   - CANCEL_COMMAND beendet einen laufenden Befehl samt Prozessbaum (ProcessJobs, Core/
//     CommandRegistry) und meldet ihn als "cancelled"; bei Notaus bleiben CANCEL_COMMAND und
//     PROCESS_KILL erlaubt (Core/AgentCommands)
//   - Ablaufzeiten nach der Uhr des Servers (serverTime im Heartbeat, Core/ClockSync); Verworfenes
//     wird als "expired" samt Grund gemeldet
//   - 401: einmal Rückfall auf das vorherige Credential (48 h), sonst — wie bei 410 — nur noch
//     einmal pro Stunde nachfragen (Core/AuthGuard)
//   - UNINSTALL_AGENT (SelfUninstall.cs)
//
// Was hier NICHT passiert: irgendetwas ausführen, das nicht in CommandRunner.cs steht. Und ein
// Befehl wird genau einmal ausgeführt — die Liste der erledigten IDs liegt auf der Platte, damit
// auch ein Neustart des Dienstes mitten in der Ausführung keine Wiederholung auslöst (Kap. 129).
[SupportedOSPlatform("windows")]
internal sealed class AgentLoop
{
    private readonly string _serverUrl;
    private readonly Random _rnd = new();
    private int _heartbeatSec = 60, _pollSec = 20, _pollWaitSec = 0, _metricsSec = 300;
    private DateTime _nextHeartbeat = DateTime.MinValue, _nextMetrics = DateTime.MinValue;
    private DateTime _nextInventory;
    // Seit 2.6: Tray in jeder Sitzung (jede Minute nachsehen), Schlüssel/Kennwörter (stündlich
    // prüfen, BitLocker nur bei Änderung senden, LAPS nach Richtlinie).
    private DateTime _nextTray = DateTime.MinValue, _nextSecrets = DateTime.UtcNow.AddMinutes(10);
    // Seit 2.8: Vertrauensliste der Signierschlüssel — beim Start und stündlich (Signing.cs).
    private DateTime _nextTrustList = DateTime.MinValue;
    private string _trustEtagHint = "";
    private readonly HashSet<string> _done;
    private readonly object _doneGate = new();
    // _quarantined: nichts ausführen, nicht einmal abfragen (Quarantäne). _halted (2.7): Notaus —
    // abfragen ja, ausführen nur die Gegenmittel (CANCEL_COMMAND, PROCESS_KILL).
    private volatile bool _quarantined, _halted;
    private string _announcedUpdate = "";

    private readonly ClockSync _clock = new();
    private readonly AuthGuard _auth = new();
    private readonly CommandRegistry _commands = new();

    // Zwei Spuren (seit 2.1): Werkzeug-Abfragen laufen zu viert parallel, alles andere strikt
    // nacheinander. Eine Prozessliste soll nicht warten, bis ein Inventarlauf fertig ist; zwei
    // Installationen gleichzeitig oder ein Neustart mitten in einem Skript dürfen nie passieren.
    private readonly SemaphoreSlim _interactive = new(4);
    private readonly SemaphoreSlim _jobs = new(1);

    public AgentLoop(string serverUrl)
    {
        _serverUrl = serverUrl;
        Policy.Load();
        Tools.PatchTools.ClearRebootMarkerIfBooted();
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
        Config.ExpirePreviousCredential();
        // Befehle holt eine eigene Schleife ab: der Long-Poll wartet bis zu 25 s auf dem Server,
        // und in der Zeit sollen Heartbeat und Messwerte nicht stehen.
        var poller = Task.Run(() => PollLoopAsync(api, ct));
        Tools.HelpPipe.Start(_serverUrl, ct);
        // 2.8: Köderdateien — eigene Schleife, tut nichts, solange die Richtlinie sie nicht einschaltet.
        Tools.CanaryTools.Start(_serverUrl, ct);

        while (!ct.IsCancellationRequested)
        {
            var credential = Config.LoadCredential();
            if (credential.Length == 0)
            {
                // Noch nicht registriert. Seit 2.7 holt der Dienst die Registrierung selbst nach,
                // solange ein Token da ist (Registry vom MSI oder weitergeführt aus --enroll).
                // Ohne Token: einmal pro Minute nachsehen, ob inzwischen einer da ist.
                try
                {
                    if (await Modes.RetryEnrollmentAsync(_serverUrl) == 0) continue;
                    if (!Config.HasEnrollmentToken()) Config.WriteStatus(false, "Nicht registriert");
                }
                catch (Exception ex)
                {
                    Config.Log($"Registrierung nachholen: {ex.Message}");
                }
                await Delay(TimeSpan.FromMinutes(1), ct);
                continue;
            }

            var now = DateTime.UtcNow;
            if (!_auth.MayAttempt(credential, now))
            {
                // 401/410 dauerhaft: nur noch einmal pro Stunde fragen. Ein ausgetauschtes
                // Credential (Wiederanlauf-Skript) hebt die Pause sofort auf (anderer Fingerabdruck).
                await Delay(TimeSpan.FromSeconds(30), ct);
                continue;
            }
            try
            {
                if (now >= _nextHeartbeat)
                {
                    await HeartbeatAsync(api, credential);
                    _nextHeartbeat = now.AddSeconds(Jitter(_heartbeatSec, 0.25));
                    if (!_auth.MayAttempt(credential, DateTime.UtcNow)) continue;
                }
                if (now >= _nextTrustList)
                {
                    _nextTrustList = now.AddMinutes(5);   // falls der Abruf wirft
                    var next = await Signing.RefreshAsync(api, credential, _clock.BoundedServerNow(DateTime.UtcNow, ClockSync.SignatureMaxSkew));
                    _nextTrustList = DateTime.UtcNow.AddSeconds(Jitter((int)next.TotalSeconds, 0.1));
                }
                // Liegengebliebene Ergebnisse zuerst — sie sagen, was aus einem Befehl geworden ist.
                if (Spool.ResultCount() > 0) await Spool.FlushResultsAsync(api, credential);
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
                if (now >= _nextTray)
                {
                    _nextTray = now.AddMinutes(1);
                    if (Policy.Bool("trayEnabled")) Tools.UserSession.EnsureTray();
                }
                if (now >= _nextSecrets && !_quarantined)
                {
                    _nextSecrets = now.AddHours(1);
                    Config.ExpirePreviousCredential();
                    if (Policy.Bool("bitlockerBackup"))
                    {
                        var b = await Tools.SecretsTools.BackupBitLockerAsync(_serverUrl, force: false, ct);
                        if (!b.Ok) Config.Log(b.Output);
                    }
                    if (Tools.SecretsTools.LapsDue())
                    {
                        var l = await Tools.SecretsTools.RotateLapsAsync(_serverUrl, ct);
                        Config.Log($"LAPS: {l.Output}");
                    }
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
        try { await poller; } catch { }
        Config.Log("Dienst beendet");
    }

    // Befehle abholen. Mit Long-Poll (der Server meldet pollWaitSeconds) kommt ein neuer Befehl
    // binnen einer Sekunde an; ohne fällt die Schleife auf das alte 20-Sekunden-Nachfragen zurück.
    private async Task PollLoopAsync(ApiClient api, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            var credential = Config.LoadCredential();
            if (credential.Length == 0 || _quarantined || !_auth.MayAttempt(credential, DateTime.UtcNow))
            {
                await Delay(TimeSpan.FromSeconds(30), ct);
                continue;
            }
            var wait = _pollWaitSec;
            var started = DateTime.UtcNow;
            int fresh;
            try
            {
                fresh = await PollAsync(api, credential, wait, ct);
            }
            catch (Exception ex)
            {
                Config.Log($"Befehlsabruf: {ex.Message}");
                fresh = -1;
            }
            if (fresh < 0)
            {
                // Server weg oder Fehler: nicht im Kreis fragen.
                await Delay(TimeSpan.FromSeconds(Jitter(15, 0.5)), ct);
            }
            else if (wait == 0)
            {
                await Delay(TimeSpan.FromSeconds(Jitter(_pollSec, 0.25)), ct);
            }
            else if (fresh == 0 && (DateTime.UtcNow - started).TotalSeconds < 1)
            {
                // Sofort zurückgekommen, aber nichts Neues dabei: der Server wartet nicht wie
                // angekündigt (älterer Stand, Proxy dazwischen) oder bietet nur schon Bekanntes an.
                // Dann nicht im Kreis fragen — sonst frisst die Schleife das Ratenlimit, und
                // Heartbeat und Ergebnisse bekommen 429 (Review 2026-09-23, Befund 1).
                await Delay(TimeSpan.FromSeconds(Jitter(10, 0.25)), ct);
            }
            else if (fresh > 0)
            {
                // Neue Befehle kamen: gleich wieder abholen, es liegt oft ein zweiter dahinter.
                await Delay(TimeSpan.FromMilliseconds(200), ct);
            }
        }
    }

    private static async Task Delay(TimeSpan span, CancellationToken ct)
    {
        try { await Task.Delay(span, ct); } catch (OperationCanceledException) { }
    }

    private double Jitter(int baseSec, double fraction) =>
        baseSec * (1 + (_rnd.NextDouble() * 2 - 1) * fraction);

    // Stunde aus der Richtlinie (Standard 03:00) plus eine Minute aus dem Rechnernamen — derselbe
    // Versatz wie bei der geplanten Aufgabe, damit ein Umstieg auf den Dienst die Nachtlast nicht
    // verschiebt.
    private static DateTime NextDaily()
    {
        var minute = Math.Abs(Environment.MachineName.GetHashCode()) % 60;
        var local = DateTime.Now.Date.AddHours(Math.Clamp(Policy.Int("inventoryHour"), 0, 23)).AddMinutes(minute);
        if (local <= DateTime.Now) local = local.AddDays(1);
        return local.ToUniversalTime();
    }

    private string HeartbeatBody() => JsonSerializer.Serialize(new
    {
        agentVersion = Program.Version,
        state = MetricsCollector.PendingRebootQuick() ? "pending_reboot" : "ok",
        serviceMode = true,
        // 2.7: gemessene Abweichung der eigenen Uhr (positiv = geht nach), null solange unbekannt.
        clockOffsetSeconds = _clock.OffsetSeconds,
    });

    private async Task HeartbeatAsync(ApiClient api, string credential)
    {
        var body = HeartbeatBody();
        var sent = DateTime.UtcNow;
        var r = await api.HeartbeatAsync(credential, body);
        var received = DateTime.UtcNow;
        if (!r.Ok)
        {
            var code = (int)r.Status;
            if (code is 401 or 410)
            {
                // Server aus einer älteren Sicherung zurückgespielt? Dann kennt er das vorherige
                // Credential. Genau einmal versuchen (AuthGuard), danach stündlich nachfragen.
                if (code == 401 && Config.LoadPreviousCredential() is { } prev &&
                    _auth.ShouldTryPrevious(credential, prev.RetiredAtUtc, DateTime.UtcNow))
                {
                    sent = DateTime.UtcNow;
                    var r2 = await api.HeartbeatAsync(prev.Credential, body);
                    received = DateTime.UtcNow;
                    if (r2.Ok && Config.RestorePreviousCredential())
                    {
                        Config.Log("Credential abgelehnt (401), das vorherige wird angenommen — Rückfall übernommen (Server vermutlich aus einer Sicherung wiederhergestellt).");
                        _auth.Accepted(prev.Credential);
                        ApplyHeartbeat(api, prev.Credential, r2.Body, sent, received);
                        return;
                    }
                }
                _auth.Rejected(credential, code, DateTime.UtcNow);
                var until = _auth.BlockedUntil(credential);
                var text = code == 410
                    ? "Kunde beim Server nicht mehr aktiv (410)"
                    : "Zugang abgelehnt (401) — Agent gesperrt, abgemeldet oder Server zurückgesetzt";
                Config.Log($"{text}; nächster Versuch {until?.ToLocalTime():HH:mm}. Wiederanlauf: in doku „Neu registrieren über MeshCentral\".");
                Config.WriteStatus(false, $"{text}, nächster Versuch {until?.ToLocalTime():HH:mm}");
                return;
            }
            Config.WriteStatus(false, ApiClient.Describe(r));
            return;
        }
        _auth.Accepted(credential);
        ApplyHeartbeat(api, credential, r.Body, sent, received);
    }

    private void ApplyHeartbeat(ApiClient api, string credential, string responseBody, DateTime sent, DateTime received)
    {
        try
        {
            using var doc = JsonDocument.Parse(responseBody);
            var root = doc.RootElement;
            // 2.7: Serverzeit (P1-5). Ablaufzeiten werden ab jetzt mit dem Versatz verglichen.
            if (root.TryGetProperty("serverTime", out var st) && st.ValueKind == JsonValueKind.String)
            {
                var before = _clock.OffsetSeconds;
                if (_clock.Update(st.GetString(), sent, received) && before is null && _clock.OffsetSeconds is { } off && Math.Abs(off) >= 60)
                    Config.Log($"Uhr dieses Geräts {ClockSync.Describe(off)} (Serverzeit) — Ablaufzeiten werden danach gerechnet.");
            }
            if (root.TryGetProperty("intervals", out var iv))
            {
                _heartbeatSec = Clamp(iv, "heartbeatSeconds", 60, 15, 600);
                _pollSec = Clamp(iv, "pollSeconds", 20, 5, 300);
                _pollWaitSec = Clamp(iv, "pollWaitSeconds", 0, 0, 25);
                _metricsSec = Clamp(iv, "metricsSeconds", 300, 60, 3600);
            }
            // Kap. 61: die effektive Richtlinie. Ändert sich die Inventar-Stunde, gilt sie ab dem
            // nächsten Lauf.
            if (root.TryGetProperty("watch", out var watch)) Watch.Apply(watch);
            // Kap. 96: Selbstupdate-Angebot. Updater.cs prüft Signatur, Prüfsumme und Authenticode.
            if (root.TryGetProperty("agentUpdate", out var au) && au.ValueKind == JsonValueKind.Object) Updater.HandleOffer(api, credential, au);
            if (root.TryGetProperty("policy", out var pol) && pol.ValueKind == JsonValueKind.Object)
            {
                var hourBefore = Policy.Int("inventoryHour");
                var modeBefore = SignaturePolicy.ParseMode(Policy.Text("signedCommands"));
                Policy.Apply(pol.GetRawText());
                if (Policy.Int("inventoryHour") != hourBefore) _nextInventory = NextDaily();
                Tools.UpdatePolicy.Apply();
                // 2.8: der Signaturmodus kommt unsigniert — jede Änderung, vor allem eine
                // Herabstufung, steht wenigstens laut im Protokoll des Geräts.
                var modeAfter = SignaturePolicy.ParseMode(Policy.Text("signedCommands"));
                if (modeAfter != modeBefore)
                {
                    // Review M3: hält der signierte Mindestmodus der Vertrauensliste dagegen, steht das dabei.
                    var effective = SignaturePolicy.EffectiveMode(modeAfter, Signing.Store.Current);
                    Config.Log($"Signaturmodus {SignaturePolicy.Name(modeBefore)} → {SignaturePolicy.Name(modeAfter)}" +
                               (modeAfter < modeBefore ? " — HERABGESETZT durch die Richtlinie des Servers" : "") +
                               (effective.FromTrustList ? $"; wirksam bleibt {effective.Text}" : ""));
                }
                // 2.8: Köderdateien an die Richtlinie angleichen (an/aus, Pfade, Aktion).
                Tools.CanaryTools.PolicyChanged();
            }
            // 2.8: wer dieser Agent beim Server ist — Maßstab für agent_id/customer_id in signierten
            // Befehlen (ein Server vor der Signaturprüfung schickt beides nicht).
            static long? Id(JsonElement r, string name) =>
                r.TryGetProperty(name, out var x) && x.ValueKind == JsonValueKind.Number && x.TryGetInt64(out var n) && n > 0 ? n : null;
            AgentIdentityStore.Observe(Id(root, "agentId"), Id(root, "customerId"));
            // 2.8: nennt der Server den Stand seiner Vertrauensliste (trustlistEtag) und ist er neu,
            // gleich holen statt bis zu einer Stunde zu warten (Widerruf eines Schlüssels).
            if (root.TryGetProperty("trustlistEtag", out var te) && te.ValueKind == JsonValueKind.String &&
                te.GetString() is { Length: > 0 and <= 200 } hint && hint != _trustEtagHint)
            {
                _trustEtagHint = hint;
                if (hint != Signing.Store.Etag) _nextTrustList = DateTime.MinValue;
            }
            // Quarantäne und Notaus (2.7 getrennt): ab Server-Stand 2.7 sagt agentQuarantined, ob
            // DIESER Agent in Quarantäne ist; commandsHalted ist der Notaus. Ein älterer Server
            // kennt nur "quarantined" (beides zusammen) — dann wie bis 2.6: gar nicht abfragen.
            var quarantinedAny = root.TryGetProperty("quarantined", out var q) && q.ValueKind == JsonValueKind.True;
            var halted = root.TryGetProperty("commandsHalted", out var h) && h.ValueKind == JsonValueKind.True;
            if (root.TryGetProperty("agentQuarantined", out var aq) && aq.ValueKind is JsonValueKind.True or JsonValueKind.False)
            {
                _quarantined = aq.ValueKind == JsonValueKind.True;
                _halted = halted;
            }
            else
            {
                _quarantined = quarantinedAny;
                _halted = false;
            }
            var version = root.TryGetProperty("versionStatus", out var v) ? v.GetString() ?? "" : "";

            // Credential-Rotation (Sicherheitsbericht 1.4, AP-6). Der Server bietet in der
            // Heartbeat-Antwort ein neues Credential an; das bisherige bleibt serverseitig noch
            // 48 Stunden gültig — und seit 2.7 auch hier (credential.prev.bin), als Rückfall für
            // den Fall, dass der Server aus einer älteren Sicherung zurückkommt.
            //
            // Misslingt das Speichern (Datei gesperrt, Platte voll) oder geht die Antwort
            // unterwegs verloren, läuft der Agent mit dem bisherigen weiter. Der Server merkt
            // beim nächsten Heartbeat, dass immer noch das alte vorgelegt wird, und bietet ein
            // NEUES Credential an (nicht dasselbe — gespeichert ist dort nur der Hash); die Frist
            // des vorgelegten beginnt dabei von vorn. Solange dieser Dienst also überhaupt
            // sprechen kann, sperrt er sich nicht selbst aus.
            if (root.TryGetProperty("rotate", out var rot) && rot.ValueKind == JsonValueKind.Object &&
                rot.TryGetProperty("credential", out var nc))
            {
                var fresh = nc.GetString() ?? "";
                if (fresh.Length > 0 && fresh != credential)
                {
                    try
                    {
                        Config.RotateCredential(fresh);
                        Config.Log("Neues Credential vom Server übernommen (planmäßige Rotation, das bisherige bleibt 48 h als Rückfall).");
                    }
                    catch (Exception ex)
                    {
                        Config.Log($"Neues Credential konnte nicht gespeichert werden — das bisherige gilt weiter: {ex.Message}");
                    }
                }
            }
            // Ein weitergeführter Token ist nach einer gelungenen Anmeldung nichts mehr wert.
            if (File.Exists(Config.PendingTokenFile)) Config.ClearEnrollmentToken("Agent meldet sich mit gültigem Credential");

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
            var clockText = _clock.OffsetSeconds is { } o && Math.Abs(o) >= 120 ? $" — Uhr {ClockSync.Describe(o)}" : "";
            var state = _quarantined ? "Verbunden (Quarantäne)"
                : _halted ? "Verbunden (Notaus: Befehle angehalten)"
                : version == "unsupported" ? "Verbunden — Version nicht mehr unterstützt" : "Verbunden";
            Config.WriteStatus(true, state + updateText + clockText);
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

    // Liefert die Zahl NEUER Befehle (0 = nichts Neues) oder -1 bei einem Fehler.
    private async Task<int> PollAsync(ApiClient api, string credential, int waitSeconds, CancellationToken ct)
    {
        var r = await api.PollCommandsAsync(credential, waitSeconds);
        // 401/410 beim Abruf: nicht selbst sperren — das entscheidet der Heartbeat (mit Rückfall auf
        // das vorherige Credential); bis dahin fragt die Schleife mit Pause weiter.
        if (!r.Ok) return -1;
        using var doc = JsonDocument.Parse(r.Body);
        if (!doc.RootElement.TryGetProperty("commands", out var list)) return 0;
        var fresh = 0;

        foreach (var c in list.EnumerateArray())
        {
            var id = c.TryGetProperty("id", out var idEl) ? idEl.GetString() ?? "" : "";
            if (id.Length == 0) continue;
            var type = c.TryGetProperty("type", out var t) ? t.GetString() ?? "" : "";

            DateTime? expiresAt = null;
            if (c.TryGetProperty("expiresAt", out var exp) &&
                DateTime.TryParse(exp.GetString(), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var parsed))
            {
                expiresAt = parsed;
            }

            // Notaus (2.7): ausgeliefert werden dann nur die Gegenmittel. Kommt trotzdem etwas
            // anderes (Befehl kurz vor dem Umlegen zugestellt), NICHT ausführen und NICHT als
            // erledigt merken — der Server bietet ihn nach Aufhebung erneut an.
            if (_halted && !AgentCommands.KillSwitchExempt(type)) continue;

            lock (_doneGate)
            {
                if (_done.Contains(id)) continue;                                          // Kap. 129: nie zweimal
            }

            // Kap. 128: abgelaufen → nicht ausführen. Seit 2.7 nach der Uhr des Servers, und der
            // Server erfährt, warum (bis 2.6 verschwand der Befehl kommentarlos).
            if (_clock.IsExpired(expiresAt, DateTime.UtcNow))
            {
                MarkDone(id);
                _ = ReportExpiredAsync(api, credential, id, type, expiresAt!.Value, "vor der Ausführung abgelaufen");
                continue;
            }

            // VOR der Ausführung als erledigt merken. Stirbt der Prozess mittendrin, wird der
            // Befehl beim Neustart nicht wiederholt — lieber ein verlorener Neustart als zwei.
            if (!MarkDone(id)) continue;

            fresh++;
            var pars = c.TryGetProperty("params", out var p) ? p.Clone() : default;
            var command = c.Clone();

            if (type == "CANCEL_COMMAND")
            {
                _ = Task.Run(() => CancelAsync(api, credential, id, pars), ct);
                continue;
            }

            var interactive = CommandRunner.IsInteractive(type);
            var gate = interactive ? _interactive : _jobs;
            _commands.Register(id);
            // Nicht abwarten: die Spur arbeitet im Hintergrund, der Abruf geht sofort weiter. Die
            // Semaphore sorgt für die Reihenfolge bzw. die Parallelitätsgrenze.
            _ = Task.Run(async () =>
            {
                await gate.WaitAsync(ct);
                try { await ExecuteAsync(api, credential, id, type, pars, command, expiresAt, interactive); }
                catch (Exception ex) { Config.Log($"Befehl {type} ({Short(id)}): {ex.Message}"); }
                finally { gate.Release(); _commands.Remove(id); }
            }, ct);
        }
        return fresh;
    }

    private bool MarkDone(string id)
    {
        lock (_doneGate)
        {
            if (!_done.Add(id)) return false;
            Config.SaveCommandHistory(_done);
            return true;
        }
    }

    private async Task ReportExpiredAsync(ApiClient api, string credential, string id, string type, DateTime expiresAt, string why)
    {
        var serverNow = _clock.ServerNow(DateTime.UtcNow);
        var text = $"Nicht ausgeführt: {why} (gültig bis {expiresAt:yyyy-MM-dd HH:mm:ss} UTC, Serverzeit jetzt {serverNow:HH:mm:ss} UTC" +
                   (_clock.OffsetSeconds is { } o && Math.Abs(o) >= 60 ? $", Uhr des Geräts {ClockSync.Describe(o)}" : "") + ")";
        Config.Log($"Befehl {type} ({Short(id)}): {text}");
        try
        {
            await api.SendResultAsync(credential, id, JsonSerializer.Serialize(new
            {
                resultId = Guid.NewGuid().ToString("N"),
                status = AgentCommands.Expired,
                output = text,
            }));
        }
        catch { }
    }

    // CANCEL_COMMAND (2.7): den Zielbefehl abbrechen. Läuft er, bricht das seinen Prozessbaum ab
    // (Job-Objekt) und ExecuteAsync meldet ihn als "cancelled"; wartet er noch in der Job-Spur,
    // startet er gar nicht erst.
    private async Task CancelAsync(ApiClient api, string credential, string id, JsonElement pars)
    {
        var target = CommandRunner.Str(pars, "commandId");
        var by = CommandRunner.Str(pars, "requestedBy");
        var outcome = target.Length > 0 ? _commands.RequestCancel(target, by) : CommandRegistry.CancelOutcome.Unknown;
        var text = outcome switch
        {
            CommandRegistry.CancelOutcome.Running => "Laufender Befehl abgebrochen, Prozessbaum beendet",
            CommandRegistry.CancelOutcome.Pending => "Befehl wartete noch in der Warteschlange des Agenten — wird nicht ausgeführt",
            CommandRegistry.CancelOutcome.AlreadyRequested => "Abbruch war bereits angefordert",
            _ => "Befehl läuft auf diesem Agenten nicht (mehr)",
        };
        Config.Log($"CANCEL_COMMAND ({Short(id)}) für {Short(target)}: {text}");
        await Spool.SendResultAsync(api, credential, id, JsonSerializer.Serialize(new
        {
            resultId = Guid.NewGuid().ToString("N"),
            status = "success",
            exitCode = 0,
            output = text,
            data = new { target, outcome = outcome.ToString().ToLowerInvariant() },
        }));
    }

    private async Task ExecuteAsync(ApiClient api, string credential, string id, string type, JsonElement pars, JsonElement command, DateTime? expiresAt, bool interactive)
    {
        var resultId = Guid.NewGuid().ToString("N");
        // Abgebrochen, während er in der Spur wartete (2.7).
        if (_commands.IsCancelled(id))
        {
            await Spool.SendResultAsync(api, credential, id, JsonSerializer.Serialize(new
            {
                resultId, status = AgentCommands.Cancelled, output = "Abgebrochen, bevor der Befehl an der Reihe war — nicht ausgeführt",
            }));
            Config.Log($"Befehl {type} ({Short(id)}) abgebrochen, bevor er an der Reihe war");
            return;
        }
        // Die Job-Spur kann warten (ein Inventarlauf vorneweg dauert Minuten). Ist der Befehl in der
        // Zeit abgelaufen, NICHT mehr ausführen — der Server hat ihn schon als "abgelaufen"
        // verbucht, und ein Neustart zwanzig Minuten zu spät ist schlimmer als keiner
        // (Review 2026-09-23, Befund 2). Seit 2.7 nach der Uhr des Servers und mit Meldung.
        if (_clock.IsExpired(expiresAt, DateTime.UtcNow))
        {
            await ReportExpiredAsync(api, credential, id, type, expiresAt!.Value, "abgelaufen, bevor er an der Reihe war");
            return;
        }
        // 2.8: Signatur (Signaturformat v1 §4/§5) — vor "läuft", damit auch die Zwischenmeldung die
        // Klasse trägt. In enforce ohne gültige Signatur: nicht ausführen, failed mit Grund.
        var sig = CommandRunner.CheckSignature(type, command, _clock, id, _serverUrl);
        var sigClass = sig.Report ? sig.Class : null;
        if (!sig.Execute)
        {
            await Spool.SendResultAsync(api, credential, id, RejectedJson(resultId, sig));
            return;
        }

        // Für Werkzeug-Abfragen kein Zwischenstand "läuft": sie dauern Sekunden, und die zusätzliche
        // Anfrage wäre bei einem Techniker, der durch die Reiter klickt, die Hälfte des Verkehrs.
        if (!interactive)
        {
            var started = await api.SendResultAsync(credential, id, WithSignature(JsonSerializer.Serialize(new { resultId, status = "running" }), sigClass));
            // 409: der Server kennt den Befehl als abgebrochen oder abgelaufen; 404: gar nicht
            // (mehr). In beiden Fällen gilt die Entscheidung des Servers, nicht der lokale Stand.
            if ((int)started.Status is 404 or 409)
            {
                Config.Log($"Befehl {type} ({Short(id)}) vom Server zurückgezogen ({(int)started.Status}) — nicht ausgeführt");
                return;
            }
            Config.Log($"Befehl {type} ({Short(id)}) gestartet");
        }

        // AP-4: Zeitgrenze aus expiresAt, gedeckelt durch die Obergrenze des Typs. Mindestens 30
        // Sekunden, damit ein knapp vor Ablauf abgeholter Befehl noch eine Chance bekommt.
        var limit = CommandRunner.LimitFor(type);
        // Skripte und Update-Installationen laufen über das Startfenster hinaus (eigene
        // Laufzeitgrenze am Server, Migration 024); alles andere endet spätestens mit expiresAt.
        if (expiresAt is { } deadline && !CommandRunner.RunsPastExpiry(type))
        {
            var remaining = deadline - _clock.ServerNow(DateTime.UtcNow);
            if (remaining < limit) limit = remaining;
        }
        if (limit < TimeSpan.FromSeconds(30)) limit = TimeSpan.FromSeconds(30);

        using var runCts = new CancellationTokenSource(limit);
        // Job-Objekt für alles, was dieser Befehl an Prozessen startet (2.7).
        using var job = ProcessJobs.Begin($"{type} ({Short(id)})");
        if (!_commands.Start(id, runCts, () => job.Terminate()))
        {
            await Spool.SendResultAsync(api, credential, id, JsonSerializer.Serialize(new
            {
                resultId, status = AgentCommands.Cancelled, output = "Abgebrochen, bevor der Befehl startete — nicht ausgeführt",
            }));
            return;
        }
        var outcome = await CommandRunner.RunAsync(type, pars, command, _serverUrl, runCts.Token);
        var cancelled = _commands.IsCancelled(id);
        // Zeitgrenze erreicht: auch nachgestartete Prozesse beenden, nicht nur den direkten Baum.
        if (runCts.IsCancellationRequested && !cancelled) job.Terminate();

        // Deinstallation (UNINSTALL_AGENT): das Endergebnis meldet der entkoppelte
        // Deinstallationslauf selbst, bevor er das Credential löscht (SelfUninstall.cs).
        if (outcome.ReportLater && !cancelled)
        {
            Config.Log($"Befehl {type} ({Short(id)}): {outcome.Output}");
            return;
        }

        var output = outcome.Output.Length > 16000 ? outcome.Output[..16000] : outcome.Output;
        // Skriptbibliothekskonvention (docs/module/doku.md): ein Skript (RUN_SCRIPT), das mit
        // Exitcode 1 endet, ist eine Warnung, kein Fehlschlag. Andere Befehlstypen (von Hand
        // eingegebenes PowerShell/CMD, Werkzeuge, Patches, ...) bleiben bei "failed" — dort hat
        // Exitcode 1 keine solche Bedeutung.
        var status = cancelled ? AgentCommands.Cancelled
            : outcome.Ok ? "success" : type == "RUN_SCRIPT" && outcome.ExitCode == 1 ? "warning" : "failed";
        if (cancelled)
        {
            var by = _commands.RequestedBy(id);
            output = $"Abgebrochen{(by.Length > 0 ? $" durch {by}" : "")} — Prozessbaum beendet.\n{output}";
            if (output.Length > 16000) output = output[..16000];
        }
        await Spool.SendResultAsync(api, credential, id, WithSignature(JsonSerializer.Serialize(new
        {
            resultId,
            status,
            exitCode = outcome.ExitCode,
            output,
            data = cancelled ? null : outcome.Data,
        }), sigClass));
        // Gekürzt (Sicherheitsbericht 1.17c): die vollständige Ausgabe gehört nicht ins lokale
        // Protokoll, und strukturierte Listen erst recht nicht.
        var logged = outcome.Output.Length > 500 ? outcome.Output[..500] + "…" : outcome.Output;
        var word = status switch { "success" => "ok", "warning" => "Warnung", "cancelled" => "abgebrochen", _ => "fehlgeschlagen" };
        Config.Log($"Befehl {type} ({Short(id)}): {word} — {logged}");
    }

    private static string Short(string id) => id.Length > 8 ? id[..8] : id;

    // "signature" erscheint nur, wenn geprüft wurde (warn/enforce bei signaturpflichtigen Typen).
    // Angehängt statt mitserialisiert, damit das Ergebnis sonst Byte für Byte bleibt, wie es war.
    // Die Klasse ist immer ein festes Wort aus Core.SignatureClass — nichts zu maskieren.
    private static string WithSignature(string json, string? cls) =>
        cls is null || !json.EndsWith('}') ? json : json[..^1] + ",\"signature\":\"" + cls + "\"}";

    // In enforce abgelehnt: failed, Exitcode 7 (1 allgemein, 2 Eingabe, 3 unbekannt, 4 Zeit,
    // 5 Richtlinie, 6 Prüfsumme), Grund „Signatur: <Klasse> — …", Klasse im Feld signature.
    private static string RejectedJson(string resultId, Core.SignaturePolicy.Decision sig)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            w.WriteString("resultId", resultId);
            w.WriteString("status", "failed");
            w.WriteNumber("exitCode", 7);
            w.WriteString("output", sig.Text);
            w.WriteString("signature", sig.Class);
            w.WriteEndObject();
        }
        return System.Text.Encoding.UTF8.GetString(ms.ToArray());
    }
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
