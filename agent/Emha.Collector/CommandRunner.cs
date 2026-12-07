using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using Emha.Collector.Tools;

namespace Emha.Collector;

// Führt Befehle aus der Warteschlange aus (Masterplan Kap. 19, 79–85).
//
// Die Liste hier ist absichtlich dieselbe wie in doku/command-state.js. Es gibt keinen generischen
// Pfad ("führe diese Zeichenkette aus"): ein Typ, der hier nicht steht, wird mit "failed"
// beantwortet, egal was der Server schickt. Was Code ausführen kann (Skripte, Terminal) kommt als
// eigene Typen dazu, hinter einer Richtlinie, die standardmäßig AUS ist (Policy.cs).
[SupportedOSPlatform("windows")]
internal static class CommandRunner
{
    // Data: strukturiertes Ergebnis (Listen), geht als "data" an den Server. Output: der Satz für
    // Menschen.
    // ReportLater (2.7): das Endergebnis meldet ein anderer Prozess (UNINSTALL_AGENT) — der Dienst
    // schickt dann nur "running" und nichts weiter.
    public sealed record Outcome(bool Ok, int ExitCode, string Output, object? Data = null)
    {
        public bool ReportLater { get; init; }
    }

    // Je Typ: Spur, Richtlinien-Fähigkeit (+ ob Vollzugriff nötig ist) und Zeitgrenze.
    //
    // "interactive" — kurze Abfragen aus der Geräteansicht; mehrere laufen parallel, ein Techniker
    // wartet auf die Antwort. "job" — alles, was dauern oder den Rechner verändern kann; strikt
    // nacheinander, damit nie zwei Installationen oder ein Neustart mitten in ein Skript fallen.
    private sealed record Spec(string Lane, string Capability, string Level, TimeSpan Limit);

    private static readonly Dictionary<string, Spec> Specs = new()
    {
        ["RUN_INVENTORY"] = new("job", "", "", TimeSpan.FromMinutes(30)),
        ["RUN_METRICS"] = new("job", "", "", TimeSpan.FromMinutes(5)),
        ["REBOOT"] = new("job", "", "", TimeSpan.FromMinutes(2)),
        ["SHUTDOWN"] = new("job", "", "", TimeSpan.FromMinutes(2)),
        ["COLLECT_LOGS"] = new("interactive", "", "", TimeSpan.FromMinutes(1)),
        ["RESTART_SERVICE"] = new("interactive", "", "", TimeSpan.FromMinutes(5)),   // 2 x 60 s Warten plus Luft
        ["SERVICE_LIST"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(2)),
        ["SERVICE_START"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(3)),
        ["SERVICE_STOP"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(3)),
        ["SERVICE_SET_STARTUP"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(1)),
        ["PROCESS_LIST"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(2)),
        ["PROCESS_KILL"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(1)),
        ["EVENTLOG_LOGS"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(2)),
        ["EVENTLOG_QUERY"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(3)),
        // Die Obergrenze hier ist nur der Deckel; das eigentliche Zeitlimit bringt das Skript bzw.
        // der Befehl mit (ScriptTools bricht den Prozessbaum dort ab).
        ["RUN_SCRIPT"] = new("job", "scriptsEnabled", "", TimeSpan.FromHours(4) + TimeSpan.FromMinutes(1)),
        ["RUN_POWERSHELL"] = new("job", "scriptsEnabled", "", TimeSpan.FromHours(1) + TimeSpan.FromMinutes(1)),
        ["RUN_CMD"] = new("job", "scriptsEnabled", "", TimeSpan.FromHours(1) + TimeSpan.FromMinutes(1)),
        ["PATCH_SCAN"] = new("job", "patchMode", "", TimeSpan.FromMinutes(30)),
        ["PATCH_INSTALL"] = new("job", "patchMode", "", TimeSpan.FromHours(3) + TimeSpan.FromMinutes(5)),
        ["FILE_LIST"] = new("interactive", "filesAccess", "", TimeSpan.FromMinutes(2)),
        ["FILE_HASH"] = new("interactive", "filesAccess", "", TimeSpan.FromMinutes(10)),
        ["FILE_MKDIR"] = new("interactive", "filesAccess", "full", TimeSpan.FromMinutes(1)),
        ["FILE_RENAME"] = new("interactive", "filesAccess", "full", TimeSpan.FromMinutes(1)),
        ["FILE_DELETE"] = new("interactive", "filesAccess", "full", TimeSpan.FromMinutes(10)),
        ["FILE_COPY"] = new("job", "filesAccess", "full", TimeSpan.FromMinutes(30)),
        ["FILE_MOVE"] = new("job", "filesAccess", "full", TimeSpan.FromMinutes(30)),
        ["FILE_PULL"] = new("job", "filesAccess", "", TimeSpan.FromMinutes(60)),
        ["FILE_PUSH"] = new("job", "filesAccess", "full", TimeSpan.FromMinutes(60)),
        ["REG_LIST"] = new("interactive", "registryAccess", "", TimeSpan.FromMinutes(1)),
        ["REG_SET_VALUE"] = new("interactive", "registryAccess", "full", TimeSpan.FromMinutes(1)),
        ["REG_DELETE_VALUE"] = new("interactive", "registryAccess", "full", TimeSpan.FromMinutes(1)),
        ["REG_CREATE_KEY"] = new("interactive", "registryAccess", "full", TimeSpan.FromMinutes(1)),
        ["REG_DELETE_KEY"] = new("interactive", "registryAccess", "full", TimeSpan.FromMinutes(1)),
        ["TERMINAL_OPEN"] = new("interactive", "terminalEnabled", "", TimeSpan.FromMinutes(1)),
        ["REMOTE_INSTALL"] = new("job", "", "", TimeSpan.FromMinutes(15)),
        ["REMOTE_UNINSTALL"] = new("job", "", "", TimeSpan.FromMinutes(5)),
        // Seit 2.7.4: offene Fernsteuerungs-Sitzungen beenden (Mesh-Agent-Dienst neu starten).
        // Interaktive Spur, damit ein laufender Job das Trennen nicht aufhält; keine Fähigkeit der
        // Richtlinie — es nimmt nur Zugriff weg. Auch bei Notaus (AgentCommands.KillSwitchExempt).
        ["REMOTE_RESET"] = new("interactive", "", "", TimeSpan.FromMinutes(2)),
        ["SOFTWARE_LIST"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(2)),
        ["SOFTWARE_UPGRADES"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(6)),
        ["WINGET_INSTALL"] = new("job", "softwareEnabled", "", TimeSpan.FromMinutes(35)),
        ["WINGET_UPGRADE"] = new("job", "softwareEnabled", "", TimeSpan.FromMinutes(35)),
        ["WINGET_UNINSTALL"] = new("job", "softwareEnabled", "", TimeSpan.FromMinutes(35)),
        ["WAKE_ON_LAN"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(1)),
        ["NETWORK_SCAN"] = new("job", "toolsEnabled", "", TimeSpan.FromMinutes(20)),
        ["USER_MESSAGE"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(1)),
        ["REBOOT_PROMPT"] = new("interactive", "", "", TimeSpan.FromMinutes(12)),
        ["BITLOCKER_BACKUP"] = new("interactive", "bitlockerBackup", "", TimeSpan.FromMinutes(3)),
        ["LAPS_ROTATE"] = new("job", "lapsEnabled", "", TimeSpan.FromMinutes(3)),
        // Seit 2.7. CANCEL_COMMAND steht nur der Vollständigkeit halber hier: der Dienst behandelt
        // ihn selbst (AgentService.CancelAsync), er läuft nie über ExecuteAsync. UNINSTALL_AGENT
        // plant nur die entkoppelte Deinstallation (SelfUninstall.cs) — deshalb kurz.
        ["CANCEL_COMMAND"] = new("interactive", "", "", TimeSpan.FromMinutes(1)),
        ["UNINSTALL_AGENT"] = new("job", "", "", TimeSpan.FromMinutes(2)),
        // Seit 2.9 (Paket B). Programm starten und Aufgabe anlegen führen Code aus → Skript-Richtlinie
        // (wie doku command-state.js); Aufgaben ansehen/ausführen/schalten/löschen sind Werkzeuge.
        ["PROCESS_START"] = new("interactive", "scriptsEnabled", "", TimeSpan.FromMinutes(1)),
        ["REG_SEARCH"] = new("interactive", "registryAccess", "", TimeSpan.FromMinutes(3)),
        ["REG_EXPORT"] = new("interactive", "registryAccess", "", TimeSpan.FromMinutes(4)),
        ["TASK_LIST"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(2)),
        // Abgleich Nr. 15: Zertifikate nur lesen.
        ["CERT_LIST"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(1)),
        // Abgleich Nr. 17: DNS-Abfrage und Traceroute ohne Shell (Tools/NetTools.cs).
        ["NET_NSLOOKUP"] = new("interactive", "toolsEnabled", "", TimeSpan.FromSeconds(30)),
        ["NET_TRACEROUTE"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(2)),
        ["TASK_RUN"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(1)),
        ["TASK_ENABLE"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(1)),
        ["TASK_DELETE"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(1)),
        ["TASK_CREATE"] = new("interactive", "scriptsEnabled", "", TimeSpan.FromMinutes(1)),
        // Lokale Benutzer (Abgleich Nr. 32): ansehen ist ein Werkzeug, ändern gibt einem Konto Rechte →
        // Skript-Richtlinie (wie doku command-state.js). Das Kennwort kommt als Geheimnis neben params.
        ["LOCALUSER_LIST"] = new("interactive", "toolsEnabled", "", TimeSpan.FromMinutes(2)),
        ["LOCALUSER_CREATE"] = new("interactive", "scriptsEnabled", "", TimeSpan.FromMinutes(3)),
        ["LOCALUSER_PASSWORD"] = new("interactive", "scriptsEnabled", "", TimeSpan.FromMinutes(3)),
        ["LOCALUSER_ENABLE"] = new("interactive", "scriptsEnabled", "", TimeSpan.FromMinutes(3)),
        ["LOCALUSER_GROUP"] = new("interactive", "scriptsEnabled", "", TimeSpan.FromMinutes(3)),
    };

    // Typen, deren Laufzeit NICHT am Startfenster (expiresAt) endet: der Server führt dafür eine
    // eigene Laufzeitgrenze (run_limit_seconds, Migration 024). Eine Installation, die kurz vor Ende
    // des Wartungsfensters beginnt, darf fertig werden.
    public static bool RunsPastExpiry(string type) => type is "PATCH_INSTALL" or "PATCH_SCAN" or "RUN_SCRIPT" or "RUN_POWERSHELL" or "RUN_CMD" or "FILE_PULL" or "FILE_PUSH"
        or "WINGET_INSTALL" or "WINGET_UPGRADE" or "WINGET_UNINSTALL" or "NETWORK_SCAN";

    public static bool IsInteractive(string type) => Specs.TryGetValue(type, out var s) && s.Lane == "interactive";

    // Seit 2.8: Signaturprüfung vor der Ausführung (Signaturformat v1 §4/§5, Core/CommandSignature.cs).
    //   off      wie bis 2.7 — Signaturen werden nicht angesehen
    //   warn     ausführen, das Ergebnis trägt signature: <Klasse>
    //   enforce  signaturpflichtige Typen nur mit gültiger Signatur; sonst failed, „Signatur: <Klasse>"
    // Welche Typen signaturpflichtig sind, steht fest im Agenten (Core/SignaturePolicy.cs), nicht
    // beim Server. Terminal: geprüft wird nur die Sitzungsöffnung (TERMINAL_OPEN); die Eingaben
    // danach laufen über den Server (TerminalTools.cs) — bekannte Grenze von Format v1.
    // Jeder Fehler in der Prüfung selbst zählt als ungültig: in enforce wird dann nicht ausgeführt.
    // Die Uhr ist die des Servers, aber höchstens ±24 h verschoben (ClockSync.BoundedServerNow);
    // die Signatur muss auf dem Server dieses Agenten entstanden sein (Origin = ServerUrl); eine
    // schon einmal ausgeführte signierte Befehls-ID gilt bis zum sicheren Ablauf als Wiederholung.
    public static Core.SignaturePolicy.Decision CheckSignature(string type, JsonElement command, Core.ClockSync clock, string id, string serverUrl)
    {
        // Review M3: der Modus der Richtlinie kommt unsigniert — die angenommene Vertrauensliste kann ihn mit
        // ihrem signierten Mindestmodus (min_mode) nur anheben, nie senken. Dieselbe Liste prüft danach die Signatur.
        var trust = Signing.Store.Current;
        var choice = Core.SignaturePolicy.EffectiveMode(Core.SignaturePolicy.ParseMode(Policy.Text("signedCommands")), trust);
        // LOCALUSER_* (außer LIST): immer „erzwingen“, egal was die Richtlinie sagt (SignaturePolicy.ModeFor).
        var mode = Core.SignaturePolicy.ModeFor(type, choice.Mode);
        if (mode == Core.SignaturePolicy.Mode.Off) return Core.SignaturePolicy.Decide(mode, false, null);
        if (!Core.SignaturePolicy.Requires(type, AgentIdentityStore.ServerClass)) return Core.SignaturePolicy.Decide(mode, false, null);
        Core.SignatureCheck check;
        try
        {
            // Kein lesbarer Server: ein Host, den es nicht gibt — dann passt keine Signatur.
            var originHost = Uri.TryCreate(serverUrl, UriKind.Absolute, out var server) ? server.Host : "-";
            var now = clock.BoundedServerNow(DateTime.UtcNow, Core.ClockSync.SignatureMaxSkew);
            check = Core.CommandSignature.Verify(command, AgentIdentityStore.Current(), trust, now, originHost);
            // Review Welle H: ungebundene Argumente eines CMD-Skripts wären in cmd.exe Code (SignaturePolicy.ArgumentRule).
            check = Core.SignaturePolicy.ArgumentRule(type, command, check);
            if (check.Ok && Signing.AlreadyExecuted(id))
                check = new Core.SignatureCheck(Core.SignatureClass.Invalid, "Befehl mit dieser Signatur wurde schon ausgeführt (Wiederholung)", check.Kid);
        }
        catch (Exception ex)
        {
            check = new Core.SignatureCheck(Core.SignatureClass.Invalid, $"Prüfung gescheitert ({ex.GetType().Name})");
        }
        var decision = Core.SignaturePolicy.WithSource(Core.SignaturePolicy.Decide(mode, true, check), choice);
        if (decision.Execute && check.Ok && check.ExpiresAtUtc is { } expires) Signing.Executed(id, expires);
        var shortId = id.Length > 8 ? id[..8] : id;
        Config.Log($"Befehl {type} ({shortId}): {check.Text}{(decision.Execute ? "" : " — NICHT ausgeführt")} [Signaturmodus {choice.Text}]");
        return decision;
    }

    // Obergrenze je Typ (Sicherheitsbericht 1.13, AP-4). expiresAt taugt allein nicht als
    // Zeitgrenze: RUN_INVENTORY läuft 24 Stunden lang nicht ab, und ein Inventarlauf, der sich an
    // einem Domain Controller festbeißt, hielte so lange die gesamte Job-Spur an.
    public static TimeSpan LimitFor(string type) => Specs.TryGetValue(type, out var s) ? s.Limit : TimeSpan.FromMinutes(5);

    // Umhüllt die eigentliche Ausführung mit der Zeitgrenze. Der Lauf selbst wird dabei NICHT
    // abgeschossen — eine halb durchgelaufene WMI-Abfrage mitten im Prozess abzubrechen ist auf
    // Windows nicht verlässlich möglich. Erreicht wird das, worauf es ankommt: die Spur ist
    // wieder frei, der Server bekommt ein Ergebnis, und der Befehl bleibt nicht ewig 'running'.
    public static Task<Outcome> RunAsync(string type, JsonElement pars, string serverUrl, CancellationToken ct = default) =>
        RunAsync(type, pars, default, serverUrl, ct);

    // command: der vollständige zugestellte Befehl (id, script, secrets …) — gebraucht nur von
    // den Skript-Typen.
    public static async Task<Outcome> RunAsync(string type, JsonElement pars, JsonElement command, string serverUrl, CancellationToken ct = default)
    {
        var work = Task.Run(() => ExecuteAsync(type, pars, command, serverUrl, ct));
        try
        {
            var finished = await Task.WhenAny(work, Task.Delay(Timeout.InfiniteTimeSpan, ct));
            if (finished == work) return await work;
        }
        catch (OperationCanceledException)
        {
            // Task.Delay wirft beim Abbruch — das ist der erwartete Weg hier, kein Fehler.
        }
        _ = work.ContinueWith(t => { _ = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
        // Seit 2.7 beendet der Aufrufer danach das Job-Objekt des Befehls (ProcessJobs) — gestartete
        // Prozesse laufen nicht mehr weiter; nur eine Abfrage im eigenen Prozess (WMI) kann das
        // nicht erreichen.
        Config.Log($"Befehl {type}: Zeitgrenze erreicht oder abgebrochen");
        return new Outcome(false, 4, "Zeitgrenze erreicht oder abgebrochen — gestartete Prozesse wurden beendet");
    }

    private static async Task<Outcome> ExecuteAsync(string type, JsonElement pars, JsonElement command, string serverUrl, CancellationToken ct)
    {
        try
        {
            if (!Specs.TryGetValue(type, out var spec)) return new Outcome(false, 3, $"Unbekannter Befehlstyp {type}");
            // Zweite Ebene (Kap. 109): die Richtlinie, die dieses Gerät zuletzt vom Server bekommen
            // hat. Der Server hat beim Anlegen dasselbe geprüft — hier fängt es der Agent ab, falls
            // ein Befehl an dieser Prüfung vorbei in die Warteschlange gelangt ist.
            if (!Policy.Allows(spec.Capability, spec.Level))
                return new Outcome(false, 5, $"Die Richtlinie dieses Geräts erlaubt das nicht ({spec.Capability})");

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
                    return ServiceTools.Control("restart", Str(pars, "service"), ct);
                case "SERVICE_START":
                    return ServiceTools.Control("start", Str(pars, "service"), ct);
                case "SERVICE_STOP":
                    return ServiceTools.Control("stop", Str(pars, "service"), ct);
                case "SERVICE_SET_STARTUP":
                    return ServiceTools.SetStartup(Str(pars, "service"), Str(pars, "startup"));
                case "SERVICE_LIST":
                    return ServiceTools.List();
                case "PROCESS_LIST":
                    return ProcessTools.List();
                case "PROCESS_KILL":
                    return ProcessTools.Kill(Int(pars, "pid") ?? 0, Bool(pars, "tree"));
                case "EVENTLOG_LOGS":
                    return EventLogTools.ListLogs();
                case "EVENTLOG_QUERY":
                {
                    var log = Str(pars, "log");
                    if (log.Length == 0) return new Outcome(false, 2, "Kein Protokoll angegeben");
                    return EventLogTools.Query(log, Str(pars, "level"), Int(pars, "eventId"), Str(pars, "source"),
                        Str(pars, "text"), Int(pars, "sinceHours") ?? 24, Math.Clamp(Int(pars, "max") ?? 100, 1, 500), ct);
                }
                case "COLLECT_LOGS":
                    return new Outcome(true, 0, TailOfLog(15000));
                case "FILE_LIST":
                    return FileTools.List(Str(pars, "path"));
                case "FILE_HASH":
                    return FileTools.Hash(Str(pars, "path"));
                case "FILE_MKDIR":
                    return FileTools.Mkdir(Str(pars, "path"));
                case "FILE_RENAME":
                    return FileTools.Rename(Str(pars, "path"), Str(pars, "newName"));
                case "FILE_DELETE":
                    return FileTools.Delete(Str(pars, "path"), Bool(pars, "recursive"));
                case "FILE_COPY":
                    return FileTools.CopyOrMove(Str(pars, "path"), Str(pars, "target"), move: false, ct);
                case "FILE_MOVE":
                    return FileTools.CopyOrMove(Str(pars, "path"), Str(pars, "target"), move: true, ct);
                case "FILE_PULL":
                    return await FileTools.PullAsync(new ApiClient(serverUrl), Config.LoadCredential(), pars, ct);
                case "FILE_PUSH":
                    return await FileTools.PushAsync(new ApiClient(serverUrl), Config.LoadCredential(), pars, ct);
                case "REG_LIST":
                    return RegistryTools.List(Str(pars, "hive"), Str(pars, "path"));
                case "REG_SET_VALUE":
                    return RegistryTools.SetValue(Str(pars, "hive"), Str(pars, "path"), Str(pars, "name"), Str(pars, "type"), Str(pars, "data"));
                case "REG_DELETE_VALUE":
                    return RegistryTools.DeleteValue(Str(pars, "hive"), Str(pars, "path"), Str(pars, "name"));
                case "REG_CREATE_KEY":
                    return RegistryTools.CreateKey(Str(pars, "hive"), Str(pars, "path"));
                case "REG_DELETE_KEY":
                    return RegistryTools.DeleteKey(Str(pars, "hive"), Str(pars, "path"));
                case "REG_SEARCH":
                {
                    var where = pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty("in", out var inList) && inList.ValueKind == JsonValueKind.Array
                        ? inList.EnumerateArray().Where(e => e.ValueKind == JsonValueKind.String).Select(e => e.GetString() ?? "").ToList()
                        : new List<string>();
                    return RegistryTools.Search(Str(pars, "hive"), Str(pars, "path"), Str(pars, "pattern"), where,
                        Math.Clamp(Int(pars, "max") ?? 200, 1, 500), TimeSpan.FromSeconds(Math.Clamp(Int(pars, "timeoutSeconds") ?? 30, 5, 120)), ct);
                }
                case "REG_EXPORT":
                    return await RegistryTools.ExportAsync(new ApiClient(serverUrl), Config.LoadCredential(), pars, ct);
                case "PROCESS_START":
                    return ProcessTools.Start(Str(pars, "path"), Str(pars, "args"), Bool(pars, "asUser"));
                case "CERT_LIST":
                    return CertTools.List(Str(pars, "store"));
                case "NET_NSLOOKUP":
                    return await NetTools.NsLookupAsync(Str(pars, "name"), Str(pars, "type"), Str(pars, "server"), ct);
                case "NET_TRACEROUTE":
                    return await NetTools.TracerouteAsync(Str(pars, "host"), Int(pars, "maxHops") ?? 30, ct);
                case "TASK_LIST":
                    return TaskTools.List(Bool(pars, "includeMicrosoft"), ct);
                case "TASK_RUN":
                    return TaskTools.Run(Str(pars, "path"));
                case "TASK_ENABLE":
                    if (!(pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty("enabled", out var en) && en.ValueKind is JsonValueKind.True or JsonValueKind.False))
                        return new Outcome(false, 2, "enabled fehlt");
                    return TaskTools.Enable(Str(pars, "path"), Bool(pars, "enabled"));
                case "TASK_DELETE":
                    return TaskTools.Delete(Str(pars, "path"));
                case "TASK_CREATE":
                    return TaskTools.Create(pars);
                case "LOCALUSER_LIST":
                    return LocalUserTools.List(ct);
                case "LOCALUSER_CREATE":
                case "LOCALUSER_PASSWORD":
                {
                    // Nur einmal zugestellt (doku leert es danach): fehlt es, nicht raten, sondern abbrechen.
                    var password = command.ValueKind == JsonValueKind.Object && command.TryGetProperty("secrets", out var lsec) ? Str(lsec, "password") : "";
                    if (password.Length == 0) return new Outcome(false, 2, "Kennwort fehlt (wird nur einmal zugestellt) — bitte neu auslösen");
                    return type == "LOCALUSER_CREATE"
                        ? LocalUserTools.Create(pars, password, ct)
                        : LocalUserTools.SetPassword(Str(pars, "sid"), password, Bool(pars, "mustChange"), ct);
                }
                case "LOCALUSER_ENABLE":
                    if (!(pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty("enabled", out var len) && len.ValueKind is JsonValueKind.True or JsonValueKind.False))
                        return new Outcome(false, 2, "enabled fehlt");
                    return LocalUserTools.Enable(Str(pars, "sid"), Bool(pars, "enabled"), ct);
                case "LOCALUSER_GROUP":
                    if (!(pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty("member", out var lm) && lm.ValueKind is JsonValueKind.True or JsonValueKind.False))
                        return new Outcome(false, 2, "member fehlt");
                    return LocalUserTools.Group(Str(pars, "sid"), Str(pars, "group"), Bool(pars, "member"), ct);
                case "TERMINAL_OPEN":
                    return TerminalTools.Open(new ApiClient(serverUrl), Config.LoadCredential(), pars);
                case "REMOTE_INSTALL":
                    // Kap. 77: "gesperrt" in der Richtlinie heißt auch: nicht einrichten.
                    if (Policy.Text("remoteConsent") == "disabled") return new Outcome(false, 5, "Fernsteuerung ist per Richtlinie gesperrt");
                    return await RemoteTools.InstallAsync(pars, serverUrl, ct);
                case "REMOTE_UNINSTALL":
                    return RemoteTools.Uninstall();
                case "REMOTE_RESET":
                    return RemoteTools.Reset();
                case "SOFTWARE_LIST":
                    return SoftwareTools.ListInstalled();
                case "SOFTWARE_UPGRADES":
                    return SoftwareTools.ListUpgrades(ct);
                case "WINGET_INSTALL":
                    return SoftwareTools.Winget("install", Str(pars, "packageId"), Str(pars, "version"), ct);
                case "WINGET_UPGRADE":
                    return SoftwareTools.Winget("upgrade", Str(pars, "packageId"), "", ct);
                case "WINGET_UNINSTALL":
                    return SoftwareTools.Winget("uninstall", Str(pars, "packageId"), "", ct);
                case "WAKE_ON_LAN":
                    return NetworkTools.WakeOnLan(Str(pars, "mac"));
                case "NETWORK_SCAN":
                {
                    // Die SNMP-Community kommt als Geheimnis neben params (nie in params selbst).
                    var community = command.ValueKind == JsonValueKind.Object && command.TryGetProperty("secrets", out var sec)
                        ? Str(sec, "community") : "";
                    return await NetworkTools.ScanAsync(Str(pars, "cidr"), community, ct);
                }
                case "USER_MESSAGE":
                {
                    var n = UserSession.Notify(Str(pars, "title").Length > 0 ? Str(pars, "title") : "Nachricht Ihrer IT", Str(pars, "text"), Bool(pars, "warning"));
                    return new Outcome(true, 0, n == 0 ? "Niemand angemeldet — Nachricht nicht zugestellt" : $"An {n} Sitzung(en) zugestellt");
                }
                case "REBOOT_PROMPT":
                    return RebootPrompt(pars);
                case "BITLOCKER_BACKUP":
                    return await SecretsTools.BackupBitLockerAsync(serverUrl, force: true, ct);
                case "LAPS_ROTATE":
                    return await SecretsTools.RotateLapsAsync(serverUrl, ct);
                case "PATCH_SCAN":
                    return PatchTools.Scan(ct);
                case "PATCH_INSTALL":
                    return PatchTools.Install(pars, ct);
                case "RUN_SCRIPT":
                    return await ScriptTools.RunLibraryScriptAsync(IdOf(command), pars, command, ct);
                case "RUN_POWERSHELL":
                    return await ScriptTools.RunCommandAsync(IdOf(command), "powershell", pars, ct);
                case "RUN_CMD":
                    return await ScriptTools.RunCommandAsync(IdOf(command), "cmd", pars, ct);
                case "REBOOT":
                    return Shutdown("/r", "Neustart");
                case "SHUTDOWN":
                    return Shutdown("/s", "Herunterfahren");
                case "UNINSTALL_AGENT":
                    return SelfUninstall.Schedule(IdOf(command), Str(pars, "hostname"));
                case "CANCEL_COMMAND":
                    return new Outcome(false, 3, "CANCEL_COMMAND wird vom Dienst selbst behandelt");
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

    // Erst das Ergebnis melden lassen (der Aufrufer schickt "success" sofort nach dieser Rückgabe),
    // dann ausführen — 30 Sekunden Vorlauf reichen dafür und geben einem angemeldeten Benutzer die
    // Meldung zu lesen.
    private static Outcome Shutdown(string flag, string label)
    {
        var psi = new ProcessStartInfo("shutdown.exe") { UseShellExecute = false, CreateNoWindow = true };
        psi.ArgumentList.Add(flag);
        psi.ArgumentList.Add("/t");
        psi.ArgumentList.Add("30");
        psi.ArgumentList.Add("/c");
        psi.ArgumentList.Add($"{label} durch {Brand.Name}");
        using var proc = Process.Start(psi);
        proc?.WaitForExit(10000);
        var ok = proc is { ExitCode: 0 };
        return new Outcome(ok, proc?.ExitCode ?? 1, ok ? $"{label} in 30 s eingeleitet" : "shutdown.exe fehlgeschlagen");
    }

    // Das Ende des eigenen Protokolls — für "der Agent tut nicht, was er soll" ohne Fernzugang.
    private static string TailOfLog(int maxChars)
    {
        try
        {
            var text = new StringBuilder();
            foreach (var file in new[] { Config.LogFile + ".1", Config.LogFile })
            {
                if (File.Exists(file))
                {
                    using var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                    using var sr = new StreamReader(fs, Encoding.UTF8);
                    text.Append(sr.ReadToEnd());
                }
            }
            var all = text.ToString();
            return all.Length <= maxChars ? all : "…" + all[^maxChars..];
        }
        catch (Exception ex)
        {
            return $"Protokoll nicht lesbar: {ex.Message}";
        }
    }

    // Neustart mit Rückfrage (seit 2.6, Kap. 94/99): "Jetzt" startet in einer Minute neu, "Später"
    // meldet der Server als Aufschub und fragt nach der Aufschubzeit erneut. Niemand angemeldet →
    // sofort neu starten (es gibt niemanden, dessen Arbeit verloren ginge).
    private static Outcome RebootPrompt(JsonElement pars)
    {
        var text = Str(pars, "text");
        var timeout = Math.Clamp(Int(pars, "timeoutSeconds") ?? 300, 30, 600);
        var (answer, user) = UserSession.Ask("Neustart erforderlich", text, timeout);
        string Restart(string reason)
        {
            var psi = new System.Diagnostics.ProcessStartInfo("shutdown.exe") { UseShellExecute = false, CreateNoWindow = true };
            foreach (var a in new[] { "/r", "/t", "60", "/c", $"Neustart durch Ihre IT ({Brand.Name}) in einer Minute. Bitte Arbeit speichern." }) psi.ArgumentList.Add(a);
            try { using var p = System.Diagnostics.Process.Start(psi); p?.WaitForExit(10000); } catch { }
            return reason;
        }
        return answer switch
        {
            UserSession.Answer.Yes => new Outcome(true, 0, Restart($"{user} hat zugestimmt — Neustart in einer Minute"), new { answer = "now", user }),
            UserSession.Answer.Nobody => new Outcome(true, 0, Restart("Niemand angemeldet — Neustart in einer Minute"), new { answer = "nobody" }),
            UserSession.Answer.No => new Outcome(true, 0, $"{user} hat auf später verschoben", new { answer = "later", user }),
            UserSession.Answer.Timeout => new Outcome(true, 0, "Keine Antwort — gilt als später", new { answer = "timeout" }),
            _ => new Outcome(false, 1, "Rückfrage konnte nicht angezeigt werden", new { answer = "failed" }),
        };
    }

    private static string IdOf(JsonElement command) =>
        command.ValueKind == JsonValueKind.Object && command.TryGetProperty("id", out var id) ? id.GetString() ?? Guid.NewGuid().ToString("N") : Guid.NewGuid().ToString("N");

    internal static string Str(JsonElement pars, string name) =>
        pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String
            ? v.GetString() ?? "" : "";

    internal static int? Int(JsonElement pars, string name) =>
        pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var i)
            ? i : null;

    internal static bool Bool(JsonElement pars, string name) =>
        pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;
}
