using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Channels;
using Emha.Collector.Core;

namespace Emha.Collector.Tools;

// Köderdateien (Agent 2.8): anlegen, überwachen, melden, auf Wunsch isolieren.
//
// Richtlinie "canary" {enabled, action alert|isolate, count, paths[], isolateDelaySeconds,
// allowHosts[], deadmanHours} — Vorgabe aus. Eingeschaltet legt der Agent je Ordner count
// unauffällige Dateien mit verlockenden Namen an (Core/CanaryLogic.cs): in %PUBLIC%\Documents, in
// den Dokumenten jedes angemeldeten Benutzers (nicht, wenn sie in OneDrive oder auf dem Netz liegen —
// Synchronisation würde sie verändern und fehlalarmieren) und in den Pfaden der Richtlinie.
//
// Überwacht wird zweifach: FileSystemWatcher (Ändern, Umbenennen, Löschen; Attribute und
// Zugriffszeiten nicht) und alle 60 s ein Hashvergleich (fängt verpasste Ereignisse und alles, was
// geschah, während der Dienst nicht lief). Eigene Schreibvorgänge sind ausgenommen (OwnWriteGuard).
//
// Auslösung → sofort Meldung über den vorhandenen Hilfe-Weg (POST /api/agent/v1/help, kind
// "canary"; ein älterer Server legt daraus einen Hilfe-Alarm an). Höchstens eine Meldung je Minute,
// weitere Treffer werden gezählt und nachgereicht. Bei action "isolate" und NUR nach einer
// angekommenen Meldung: lokale Isolation mit genau dem Bibliotheksskript des Vorfall-Modus
// (Resources/isolate-device.ps1: nur der RMM-Server bleibt erreichbar, Totmannschalter). Aufheben
// nur vom Server aus (Vorfall → „Isolierung aufheben" bzw. Skript unisolate-device).
[SupportedOSPlatform("windows")]
internal static class CanaryTools
{
    private static readonly TimeSpan TickInterval = TimeSpan.FromSeconds(60);
    private const int MaxDirectories = 20;

    private enum Signal { File, Overflow, Policy, Isolated }
    private sealed record Ev(Signal Kind, WatcherChangeTypes Change = 0, string Path = "", string OldPath = "");
    private sealed record Unsent(CanaryReport.Hit Hit, int Hits, int Attempts);

    private static readonly Channel<Ev> Events = Channel.CreateBounded<Ev>(new BoundedChannelOptions(1000) { FullMode = BoundedChannelFullMode.DropOldest });
    private static readonly OwnWriteGuard Guard = new();
    private static readonly CanaryDebouncer Debounce = new();
    private static readonly CanaryIsolationGate IsolationGate = new();
    private static readonly Dictionary<string, FileSystemWatcher> Watchers = new(StringComparer.OrdinalIgnoreCase);
    private static readonly HashSet<string> Names = new(CanaryFiles.Templates.Select(t => t.Name), StringComparer.OrdinalIgnoreCase);
    private static readonly HashSet<string> Complained = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Random Rnd = new();

    private static CanaryState _state = new();
    private static CanaryConfig _config = CanaryConfig.Off;
    private static string _serverUrl = "";
    private static int _started;
    private static volatile bool _isolating;
    private static Unsent? _unsent;
    private static CanaryReport.Hit? _lastHit;
    private static DateTime? _lastDelivered;

    private static string StateFile => Path.Combine(Config.DataDir, "canary.json");

    // Zustandsordner des Isolier-Skripts: gibt es dort state.json, ist das Gerät isoliert.
    private static string IsolationStateFile => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),
        @"System32\config\systemprofile\AppData\Local\emha\isolation\state.json");

    public static void Start(string serverUrl, CancellationToken ct)
    {
        if (Interlocked.Exchange(ref _started, 1) == 1) return;
        _serverUrl = serverUrl;
        _ = Task.Run(() => LoopAsync(ct));
    }

    // Nach jeder neuen Richtlinie (Heartbeat): gleich angleichen statt erst zum nächsten Takt.
    public static void PolicyChanged()
    {
        if (Volatile.Read(ref _started) == 1) Events.Writer.TryWrite(new Ev(Signal.Policy));
    }

    private static async Task LoopAsync(CancellationToken ct)
    {
        _state = LoadState();
        var nextTick = DateTime.MinValue;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var due = nextTick - DateTime.UtcNow;
                if (due <= TimeSpan.Zero)
                {
                    await TickAsync(ct);
                    nextTick = DateTime.UtcNow + TickInterval;
                    continue;
                }
                using (var wait = CancellationTokenSource.CreateLinkedTokenSource(ct))
                {
                    wait.CancelAfter(due);
                    try { await Events.Reader.WaitToReadAsync(wait.Token); }
                    catch (OperationCanceledException) { continue; }
                }
                while (Events.Reader.TryRead(out var ev))
                {
                    switch (ev.Kind)
                    {
                        case Signal.Policy:
                            nextTick = DateTime.MinValue;
                            break;
                        case Signal.Isolated:
                            _state.IsolatedUtc = DateTime.UtcNow;
                            SaveState();
                            break;
                        case Signal.Overflow:
                            await CheckAllAsync(ct);
                            break;
                        default:
                            await HandleAsync(ev, ct);
                            break;
                    }
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                // Die Köder dürfen den Dienst nie mitnehmen.
                Config.Log($"Köderdateien: {ex.Message}");
                nextTick = DateTime.UtcNow + TickInterval;
            }
        }
        StopWatchers();
    }

    // --- Takt: Richtlinie angleichen, prüfen, nachmelden ------------------------------------------

    private static async Task TickAsync(CancellationToken ct)
    {
        var cfg = CanaryConfig.Parse(Policy.Element("canary"));
        var changed = cfg.Fingerprint != _config.Fingerprint;
        _config = cfg;

        if (!cfg.Enabled)
        {
            if (_state.Entries.Count == 0 && Watchers.Count == 0) return;
            StopWatchers();
            var (removed, kept) = RemoveFiles(_state.Entries);
            _state = new CanaryState { IsolatedUtc = _state.IsolatedUtc };
            SaveState();
            Config.Log($"Köderdateien ausgeschaltet: {removed} entfernt{(kept > 0 ? $", {kept} verändert und deshalb liegen gelassen" : "")}");
            return;
        }
        if (changed)
            Config.Log($"Köderdateien an: {cfg.Count} je Ordner, Aktion {(cfg.Isolate ? $"isolieren{(cfg.IsolateDelaySeconds > 0 ? $" nach {cfg.IsolateDelaySeconds} s" : "")}" : "nur melden")}");

        await CheckAllAsync(ct);

        // Ausgelöste Köder nach einer Stunde aus dem Bestand nehmen; die Lücke füllt EnsureCanaries.
        var now = DateTime.UtcNow;
        foreach (var e in _state.Entries.Where(e => CanaryCheck.NeedsRearm(e, now)).ToList())
        {
            if (File.Exists(e.Path) && HashOf(e.Path) is { } h && string.Equals(h, e.Sha256, StringComparison.OrdinalIgnoreCase))
                e.TriggeredUtc = null;          // wieder im Originalzustand: weiter benutzen
            else
                _state.Entries.Remove(e);       // verändert (Beweis) oder weg: nicht mehr unser Köder
        }
        // Benutzerprofil gelöscht (der ganze Ordner ist weg): dessen Köder austragen, ohne Alarm.
        var profiles = ProfilesRoot();
        _state.Entries.RemoveAll(e => profiles.Length > 0 && e.Path.StartsWith(profiles + "\\", StringComparison.OrdinalIgnoreCase)
                                      && Path.GetDirectoryName(e.Path) is { } d && !Directory.Exists(d));

        var configured = ConfiguredDirectories(cfg);
        var dirs = DesiredDirectories(configured);
        foreach (var dir in dirs) EnsureCanaries(dir, cfg.Count);
        RemoveUndesired(configured);
        SyncWatchers();
        SaveState();

        await FlushReportsAsync(ct);
    }

    // %PUBLIC%\Documents und die Pfade der Richtlinie — unabhängig davon, ob der Ordner gerade da ist
    // (ein abgezogenes Laufwerk soll seine Köder nicht verlieren).
    private static List<string> ConfiguredDirectories(CanaryConfig cfg)
    {
        var list = new List<string> { Path.TrimEndingDirectorySeparator(Environment.GetFolderPath(Environment.SpecialFolder.CommonDocuments)) };
        foreach (var p in cfg.Paths)
        {
            var expanded = Environment.ExpandEnvironmentVariables(p);
            if (CanaryConfig.ValidPath(expanded) is { } ok && !ok.StartsWith('%')) list.Add(Path.TrimEndingDirectorySeparator(ok));
            else if (Complained.Add(p)) Config.Log($"Köderdateien: Pfad {p} ungültig");
        }
        return list.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    // Wo jetzt Köder liegen sollen: die konfigurierten Ordner, die es gibt und die taugen, dazu die
    // Dokumente der angemeldeten Benutzer.
    private static List<string> DesiredDirectories(List<string> configured)
    {
        var list = new List<string>();
        void Add(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw) || list.Count >= MaxDirectories) return;
            var dir = Path.TrimEndingDirectorySeparator(raw.Trim());
            var why = Unsuitable(dir);
            if (why.Length > 0)
            {
                if (Complained.Add(dir)) Config.Log($"Köderdateien: {dir} übersprungen — {why}");
                return;
            }
            if (!list.Contains(dir, StringComparer.OrdinalIgnoreCase)) list.Add(dir);
        }
        foreach (var dir in configured) Add(dir);
        try
        {
            foreach (var (_, docs) in UserSession.DocumentFolders()) Add(docs);
        }
        catch (Exception ex)
        {
            if (Complained.Add("<sessions>")) Config.Log($"Köderdateien: Dokumente der Benutzer nicht ermittelbar — {ex.Message}");
        }
        return list;
    }

    // "" = geeignet, sonst der Grund.
    private static string Unsuitable(string dir)
    {
        if (dir.StartsWith(@"\\", StringComparison.Ordinal)) return "Netzwerkpfad";
        if (dir.Split('\\').Any(seg => seg.StartsWith("OneDrive", StringComparison.OrdinalIgnoreCase))) return "liegt in OneDrive (Synchronisation würde Fehlalarme auslösen)";
        var windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        foreach (var system in new[] { windows, Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) })
        {
            if (system.Length > 0 && dir.StartsWith(system, StringComparison.OrdinalIgnoreCase)) return "Systemordner";
        }
        try
        {
            var info = new DirectoryInfo(dir);
            if (!info.Exists) return "Ordner gibt es nicht";
            if (info.Attributes.HasFlag(FileAttributes.ReparsePoint)) return "Umleitung (Junction/Link)";
        }
        catch (Exception ex)
        {
            return ex.Message;
        }
        return "";
    }

    private static void EnsureCanaries(string dir, int count)
    {
        var here = _state.Entries.Where(e => SameDir(e.Path, dir)).ToList();
        var need = count - here.Count;
        if (need <= 0) return;
        foreach (var t in CanaryFiles.Pick(need, Rnd, name => !File.Exists(Path.Combine(dir, name)) && _state.Find(Path.Combine(dir, name)) is null))
        {
            var path = Path.Combine(dir, t.Name);
            var bytes = CanaryFiles.Content(t, Rnd);
            Guard.Register(path, DateTime.UtcNow);
            try
            {
                // CreateNew: eine vorhandene Datei — auch eine gleichnamige des Benutzers — wird nie überschrieben.
                using (var fs = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None)) fs.Write(bytes);
                // Alt aussehen: nicht in „Zuletzt verwendet", nicht oben in der Datumsansicht.
                var created = DateTime.UtcNow.AddDays(-Rnd.Next(300, 900)).AddMinutes(-Rnd.Next(0, 1440));
                File.SetCreationTimeUtc(path, created);
                File.SetLastWriteTimeUtc(path, created.AddDays(Rnd.Next(0, 40)).AddMinutes(Rnd.Next(0, 600)));
                _state.Entries.Add(new CanaryState.Entry { Path = path, Sha256 = CanaryFiles.Sha256Hex(bytes), CreatedUtc = DateTime.UtcNow });
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                if (Complained.Add(path)) Config.Log($"Köderdatei {path} nicht angelegt: {ex.Message}");
            }
        }
    }

    // Ordner aus der Richtlinie gestrichen: dortige Köder entfernen. Benutzerdokumente bleiben, auch
    // wenn der Benutzer gerade abgemeldet ist (die Dateien sind ja noch da und werden überwacht).
    private static void RemoveUndesired(List<string> configured)
    {
        var profiles = ProfilesRoot();
        var gone = _state.Entries.Where(e =>
                !configured.Any(d => SameDir(e.Path, d)) &&
                !(profiles.Length > 0 && e.Path.StartsWith(profiles + "\\", StringComparison.OrdinalIgnoreCase)))
            .ToList();
        if (gone.Count == 0) return;
        var (removed, kept) = RemoveFiles(gone);
        foreach (var e in gone) _state.Entries.Remove(e);
        Config.Log($"Köderdateien: {removed} aus nicht mehr vorgesehenen Ordnern entfernt{(kept > 0 ? $", {kept} verändert liegen gelassen" : "")}");
    }

    // --- Überwachung ---------------------------------------------------------------------------------

    private static void SyncWatchers()
    {
        var dirs = _state.Entries.Select(e => Path.GetDirectoryName(e.Path) ?? "").Where(d => d.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        foreach (var old in Watchers.Keys.Where(k => !dirs.Contains(k, StringComparer.OrdinalIgnoreCase)).ToList())
        {
            Watchers[old].Dispose();
            Watchers.Remove(old);
        }
        foreach (var dir in dirs.Where(d => !Watchers.ContainsKey(d)))
        {
            try
            {
                var w = new FileSystemWatcher(dir)
                {
                    IncludeSubdirectories = false,
                    // Nur Name, Inhalt und Größe — Attribute, Zugriffszeit und Rechte lösen nie aus.
                    NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite | NotifyFilters.Size,
                    InternalBufferSize = 64 * 1024,
                };
                w.Changed += (_, e) => Enqueue(e.ChangeType, e.FullPath, "");
                w.Created += (_, e) => Enqueue(e.ChangeType, e.FullPath, "");
                w.Deleted += (_, e) => Enqueue(e.ChangeType, e.FullPath, "");
                w.Renamed += (_, e) => Enqueue(WatcherChangeTypes.Renamed, e.FullPath, e.OldFullPath);
                w.Error += (_, _) => Events.Writer.TryWrite(new Ev(Signal.Overflow));
                w.EnableRaisingEvents = true;
                Watchers[dir] = w;
            }
            catch (Exception ex)
            {
                if (Complained.Add("watch:" + dir)) Config.Log($"Köderdateien: {dir} nicht überwachbar ({ex.Message}) — Hashprüfung alle 60 s bleibt");
            }
        }
    }

    // Aus dem Ereignis-Thread des Wächters: nur Dateien mit Köder-Namen, sonst nichts.
    private static void Enqueue(WatcherChangeTypes change, string path, string oldPath)
    {
        if (Names.Contains(Path.GetFileName(path)) || (oldPath.Length > 0 && Names.Contains(Path.GetFileName(oldPath))))
            Events.Writer.TryWrite(new Ev(Signal.File, change, path, oldPath));
    }

    private static void StopWatchers()
    {
        foreach (var w in Watchers.Values)
        {
            try { w.EnableRaisingEvents = false; w.Dispose(); } catch { }
        }
        Watchers.Clear();
    }

    private static async Task HandleAsync(Ev ev, CancellationToken ct)
    {
        if (!_config.Enabled) return;
        var now = DateTime.UtcNow;
        CanaryState.Entry? Armed(string path) =>
            path.Length > 0 && _state.Find(path) is { TriggeredUtc: null } e && !Guard.IsOwn(e.Path, now) ? e : null;

        if (ev.Change == WatcherChangeTypes.Renamed)
        {
            if (Armed(ev.OldPath) is { } moved) await TriggerAsync(moved, CanaryEvent.Renamed, ev.Path, null, ct);
            if (Armed(ev.Path) is { } replaced) await VerifyAsync(replaced, ct);   // etwas wurde AUF den Köder umbenannt
        }
        else if (ev.Change == WatcherChangeTypes.Deleted)
        {
            if (Armed(ev.Path) is { } deleted && !await FolderRemovedAsync(deleted.Path, ct))
                await TriggerAsync(deleted, CanaryEvent.Deleted, "", null, ct);
        }
        else if (Armed(ev.Path) is { } changed)
        {
            await VerifyAsync(changed, ct);
        }
    }

    // Verschwindet der ganze Ordner (Profil beim Abmelden gelöscht, Ordner verschoben), ist das kein
    // Angriff auf einen Köder: kurz abwarten, dann die Köder dieses Ordners stillschweigend austragen.
    private static async Task<bool> FolderRemovedAsync(string path, CancellationToken ct)
    {
        await Task.Delay(1500, ct);
        var dir = Path.GetDirectoryName(path);
        if (dir is null || Directory.Exists(dir)) return false;
        var gone = _state.Entries.Where(e => SameDir(e.Path, dir)).ToList();
        foreach (var e in gone) _state.Entries.Remove(e);
        SaveState();
        Config.Log($"Köderdateien: Ordner {dir} ist weg — {gone.Count} Köder ausgetragen, kein Alarm");
        return true;
    }

    // Nach einem Ereignis: wer hat die Datei offen (solange sie es noch ist), dann Hash mit kurzen
    // Wiederholungen. Bleibt sie nach drei Sekunden gesperrt, schreibt jemand — das löst aus.
    private static async Task VerifyAsync(CanaryState.Entry e, CancellationToken ct)
    {
        var who = WhoHasOpen(e.Path);
        for (var attempt = 0; attempt < 6; attempt++)
        {
            if (!File.Exists(e.Path))
            {
                if (!await FolderRemovedAsync(e.Path, ct)) await TriggerAsync(e, CanaryEvent.Deleted, "", who, ct);
                return;
            }
            var hash = HashOf(e.Path);
            if (hash is not null)
            {
                var result = CanaryCheck.Evaluate(true, false, hash, e.Sha256);
                if (result != CanaryEvent.None) await TriggerAsync(e, result, "", who, ct);
                return;
            }
            await Task.Delay(500, ct);
        }
        await TriggerAsync(e, CanaryCheck.Evaluate(true, true, null, e.Sha256), "", who, ct);
    }

    // Takt und Pufferüberlauf: alle scharfen Köder per Hash. Eine gerade gesperrte Datei wird hier
    // nicht als Auslösung gewertet (Virenscanner, Sicherung), sondern beim nächsten Takt erneut
    // geprüft; ein ganz fehlender Ordner (Laufwerk abgezogen) auch nicht.
    private static async Task CheckAllAsync(CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        foreach (var e in _state.Entries.Where(x => x.TriggeredUtc is null && !Guard.IsOwn(x.Path, now)).ToList())
        {
            if (Path.GetDirectoryName(e.Path) is not { } dir || !Directory.Exists(dir)) continue;
            var exists = File.Exists(e.Path);
            var hash = exists ? HashOf(e.Path) : null;
            if (exists && hash is null) continue;
            var result = CanaryCheck.Evaluate(exists, false, hash, e.Sha256);
            if (result != CanaryEvent.None) await TriggerAsync(e, result, "", null, ct);
        }
    }

    private static string? HashOf(string path)
    {
        try
        {
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return Convert.ToHexString(SHA256.HashData(fs)).ToLowerInvariant();
        }
        catch
        {
            return null;
        }
    }

    // --- Auslösen, melden, isolieren --------------------------------------------------------------

    private static async Task TriggerAsync(CanaryState.Entry e, CanaryEvent what, string newPath, (string Name, int Pid)? who, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        e.TriggeredUtc = now;
        SaveState();
        who ??= what == CanaryEvent.Deleted ? null : WhoHasOpen(e.Path);
        var users = string.Join(", ", UserSession.ActiveSessions().Select(s => s.User).Distinct(StringComparer.OrdinalIgnoreCase).Take(3));
        var hit = new CanaryReport.Hit(what, e.Path, newPath, now, who?.Name ?? "", who?.Pid, users);
        _lastHit = hit;
        Config.Log($"KÖDERDATEI AUSGELÖST: {e.Path} {CanaryCheck.Word(what)}{(newPath.Length > 0 ? $" → {newPath}" : "")}; Prozess {(who is { } w ? $"{w.Name} (PID {w.Pid})" : "unbekannt")}; Benutzer {(users.Length > 0 ? users : "-")}");
        IsolationGate.Record(what, e.Path, now);
        var hits = Debounce.Hit(now);
        if (hits > 0) await ReportAsync(hit, hits, 1, ct);
        else MaybeIsolate(hit, ct);   // weiterer Treffer in derselben Minute: Meldung kommt nach, isoliert wird jetzt
    }

    private static async Task FlushReportsAsync(CancellationToken ct)
    {
        var due = Debounce.TakeDue(DateTime.UtcNow);
        if (_unsent is { } u)
        {
            if (u.Attempts >= 60)
            {
                Config.Log("Köder-Meldung nach einer Stunde Fehlversuchen aufgegeben — keine Isolierung ohne Rückmeldung");
                _unsent = null;
            }
            else
            {
                await ReportAsync(u.Hit, u.Hits + due, u.Attempts + 1, ct);
                return;
            }
        }
        if (due > 0 && _lastHit is { } last) await ReportAsync(last, due, 1, ct);
    }

    private static async Task ReportAsync(CanaryReport.Hit hit, int hits, int attempt, CancellationToken ct)
    {
        var cfg = _config;
        var now = DateTime.UtcNow;
        var isolation = !cfg.Isolate ? "none"
            : File.Exists(IsolationStateFile) ? "skipped"
            : IsolationGate.Ready(now, _state.Entries.Count) ? "pending" : "waiting";
        var body = CanaryReport.Body(hit, hits, cfg.Action, isolation, cfg.IsolateDelaySeconds,
            isolation == "skipped" ? "Gerät ist bereits isoliert" : "");
        if (!await PostAsync(body, ct))
        {
            // Ohne angekommene Meldung keine Isolierung: sonst wüsste niemand, warum das Gerät vom Netz ist.
            _unsent = new Unsent(hit, hits, attempt);
            return;
        }
        _unsent = null;
        _lastDelivered = now;
        MaybeIsolate(hit, ct);
    }

    // Isolieren nur mit action isolate, nach einer in den letzten zehn Minuten angekommenen Meldung
    // und wenn das Bild eindeutig ist (CanaryIsolationGate: zwei veränderte Köder).
    private static void MaybeIsolate(CanaryReport.Hit hit, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        if (!_config.Isolate || _isolating || File.Exists(IsolationStateFile)) return;
        if (_lastDelivered is not { } delivered || now - delivered > CanaryIsolationGate.Window) return;
        if (!IsolationGate.Ready(now, _state.Entries.Count)) return;
        _isolating = true;
        _ = Task.Run(() => IsolateAsync(hit, ct), CancellationToken.None);
    }

    private static async Task<bool> PostAsync(string body, CancellationToken ct)
    {
        var credential = Config.LoadCredential();
        if (credential.Length == 0 || _serverUrl.Length == 0)
        {
            Config.Log("Köder-Meldung nicht möglich: nicht registriert");
            return false;
        }
        var r = await new ApiClient(_serverUrl).PostJsonAsync(credential, "/api/agent/v1/help", body, ct);
        if (!r.Ok) Config.Log($"Köder-Meldung nicht zugestellt: {ApiClient.Describe(r)} — neuer Versuch in einer Minute");
        return r.Ok;
    }

    private static async Task IsolateAsync(CanaryReport.Hit hit, CancellationToken ct)
    {
        try
        {
            var delay = _config.IsolateDelaySeconds;
            if (delay > 0)
            {
                Config.Log($"Köder: Isolierung in {delay} s (abbrechen: Richtlinie auf „nur melden“ oder aus)");
                await Task.Delay(TimeSpan.FromSeconds(delay), ct);
            }
            // Bedenkzeit: die Richtlinie zählt, wie sie JETZT ist. Die Zustandsmeldungen tragen die
            // Aktion, die ausgelöst hat ("isolate"), auch wenn die Richtlinie inzwischen anders steht.
            var cfg = CanaryConfig.Parse(Policy.Element("canary"));
            if (!cfg.Isolate)
            {
                Config.Log("Köder: Isolierung abgebrochen — Richtlinie verlangt sie nicht mehr");
                await PostAsync(CanaryReport.Body(hit, 0, "isolate", "aborted", 0), ct);
                return;
            }
            if (File.Exists(IsolationStateFile))
            {
                await PostAsync(CanaryReport.Body(hit, 0, "isolate", "skipped", 0, "Gerät ist bereits isoliert"), ct);
                return;
            }
            var outcome = await RunIsolationAsync(cfg, ct);
            var first = outcome.Output.Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.Length > 0) ?? "";
            // isolate-device: 0 isoliert, 1 isoliert ohne Totmannschalter, 2 nicht isoliert (nichts geändert)
            var isolated = outcome.ExitCode is 0 or 1;
            Config.Log($"Köder: {(isolated ? "Gerät isoliert" : "Isolierung gescheitert")} — {first}");
            if (isolated) Events.Writer.TryWrite(new Ev(Signal.Isolated));
            await PostAsync(CanaryReport.Body(hit, 0, "isolate", isolated ? "isolated" : "failed", 0, first), ct);
        }
        catch (OperationCanceledException)
        {
            // Dienst endet während der Bedenkzeit: nicht isolieren.
        }
        catch (Exception ex)
        {
            Config.Log($"Köder: Isolierung gescheitert — {ex.Message}");
            try { await PostAsync(CanaryReport.Body(hit, 0, "isolate", "failed", 0, $"Fehler: {ex.GetType().Name}"), ct); } catch { }
        }
        finally
        {
            _isolating = false;
        }
    }

    private static async Task<CommandRunner.Outcome> RunIsolationAsync(CanaryConfig cfg, CancellationToken ct)
    {
        using var stream = typeof(CanaryTools).Assembly.GetManifestResourceStream("isolate-device.ps1");
        if (stream is null) return new CommandRunner.Outcome(false, 2, "ERGEBNIS: Isolier-Skript fehlt im Agenten");
        using var reader = new StreamReader(stream, Encoding.UTF8);
        var body = await reader.ReadToEndAsync(ct);
        var server = new Uri(_serverUrl);
        var hosts = new List<string> { server.Host };
        hosts.AddRange(cfg.AllowHosts.Where(h => !hosts.Contains(h, StringComparer.OrdinalIgnoreCase)));
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Apply"] = "true",
            ["AllowHosts"] = string.Join(",", hosts),
            ["StopShares"] = "true",
            ["DeadmanHours"] = cfg.DeadmanHours.ToString(System.Globalization.CultureInfo.InvariantCulture),
            ["TestPort"] = (server.IsDefaultPort ? 443 : server.Port).ToString(System.Globalization.CultureInfo.InvariantCulture),
        };
        return await ScriptTools.RunBundledAsync($"canaryisolate{DateTime.UtcNow:yyyyMMddHHmmss}", body, values, TimeSpan.FromMinutes(5), ct);
    }

    // --- Wer hat die Datei offen? (Restart-Manager, best effort) -----------------------------------

    [StructLayout(LayoutKind.Sequential)]
    private struct RM_UNIQUE_PROCESS
    {
        public int ProcessId;
        public System.Runtime.InteropServices.ComTypes.FILETIME StartTime;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct RM_PROCESS_INFO
    {
        public RM_UNIQUE_PROCESS Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string AppName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string ServiceShortName;
        public int ApplicationType;
        public uint AppStatus;
        public uint TSSessionId;
        [MarshalAs(UnmanagedType.Bool)] public bool Restartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    private static extern int RmStartSession(out uint handle, int flags, StringBuilder sessionKey);

    [DllImport("rstrtmgr.dll")]
    private static extern int RmEndSession(uint handle);

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    private static extern int RmRegisterResources(uint handle, uint fileCount, string[] files, uint appCount, IntPtr apps, uint serviceCount, IntPtr services);

    [DllImport("rstrtmgr.dll")]
    private static extern int RmGetList(uint handle, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[]? info, out uint rebootReasons);

    private static (string Name, int Pid)? WhoHasOpen(string path)
    {
        if (!File.Exists(path)) return null;
        try
        {
            if (RmStartSession(out var session, 0, new StringBuilder(33)) != 0) return null;
            try
            {
                if (RmRegisterResources(session, 1, new[] { path }, 0, IntPtr.Zero, 0, IntPtr.Zero) != 0) return null;
                uint count = 0;
                var rc = RmGetList(session, out var needed, ref count, null, out _);
                if (rc != 234 || needed == 0) return null;   // 234 = ERROR_MORE_DATA: es gibt Einträge
                var list = new RM_PROCESS_INFO[needed];
                count = needed;
                if (RmGetList(session, out _, ref count, list, out _) != 0) return null;
                foreach (var p in list.Take((int)count))
                {
                    if (p.Process.ProcessId == Environment.ProcessId) continue;
                    string name;
                    try { using var proc = Process.GetProcessById(p.Process.ProcessId); name = proc.ProcessName + ".exe"; }
                    catch { name = p.AppName; }
                    return (name, p.Process.ProcessId);
                }
                return null;
            }
            finally
            {
                RmEndSession(session);
            }
        }
        catch
        {
            return null;
        }
    }

    // --- Zustand, Aufräumen, Anzeige ------------------------------------------------------------

    private static CanaryState LoadState()
    {
        try { return File.Exists(StateFile) ? CanaryState.Parse(File.ReadAllText(StateFile)) : new CanaryState(); }
        catch { return new CanaryState(); }
    }

    private static void SaveState()
    {
        try
        {
            Config.EnsureDataDir();
            var tmp = StateFile + ".tmp";
            File.WriteAllText(tmp, _state.Serialize(), new UTF8Encoding(false));
            File.Move(tmp, StateFile, overwrite: true);
        }
        catch (Exception ex)
        {
            Config.Log($"Köderdateien: Zustand nicht gespeichert — {ex.Message}");
        }
    }

    // Nur unveränderte Köder werden gelöscht; eine veränderte Datei kann Beweis sein (oder inzwischen
    // dem Benutzer gehören) und bleibt liegen.
    private static (int Removed, int Kept) RemoveFiles(IEnumerable<CanaryState.Entry> entries)
    {
        int removed = 0, kept = 0;
        foreach (var e in entries)
        {
            try
            {
                if (!File.Exists(e.Path)) continue;
                if (!string.Equals(HashOf(e.Path), e.Sha256, StringComparison.OrdinalIgnoreCase)) { kept++; continue; }
                Guard.Register(e.Path, DateTime.UtcNow);
                File.Delete(e.Path);
                removed++;
            }
            catch
            {
                kept++;
            }
        }
        return (removed, kept);
    }

    // Deinstallation (Modes.UninstallAsync): der Dienst ist schon gestoppt.
    public static void RemoveAll(Action<string> report)
    {
        try
        {
            var state = LoadState();
            if (state.Entries.Count == 0) return;
            var (removed, kept) = RemoveFiles(state.Entries);
            report($"{removed} Köderdatei(en) entfernt{(kept > 0 ? $", {kept} verändert und liegen gelassen" : "")}.");
            if (File.Exists(StateFile)) File.Delete(StateFile);
        }
        catch (Exception ex)
        {
            report($"Köderdateien konnten nicht entfernt werden: {ex.Message}");
        }
    }

    public static string Describe()
    {
        var cfg = CanaryConfig.Parse(Policy.Element("canary"));
        var state = LoadState();
        if (!cfg.Enabled && state.Entries.Count == 0) return "aus";
        var dirs = state.Entries.Select(e => Path.GetDirectoryName(e.Path)).Distinct(StringComparer.OrdinalIgnoreCase).Count();
        var triggered = state.Entries.Count(e => e.TriggeredUtc is not null);
        return $"{(cfg.Enabled ? (cfg.Isolate ? "an (isolieren)" : "an (melden)") : "aus")}, {state.Entries.Count} Datei(en) in {dirs} Ordner(n)" +
               (triggered > 0 ? $", {triggered} ausgelöst" : "") +
               (File.Exists(IsolationStateFile) ? ", Gerät ist isoliert" : "");
    }

    private static bool SameDir(string file, string dir) =>
        string.Equals(Path.GetDirectoryName(file), dir, StringComparison.OrdinalIgnoreCase);

    // Ordner der Benutzerprofile (C:\Users), abgeleitet aus %PUBLIC%\Documents.
    private static string ProfilesRoot() =>
        Path.GetDirectoryName(Environment.GetFolderPath(Environment.SpecialFolder.CommonDocuments)) is { } pub
            ? Path.GetDirectoryName(pub) ?? "" : "";
}
