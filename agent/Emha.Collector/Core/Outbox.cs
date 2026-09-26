using System.Text;
using System.Text.RegularExpressions;

namespace Emha.Collector.Core;

// Postausgang auf der Platte (Masterplan Kap. 15, 105; seit 2.7 Tiefen-Audit A8 P1-8).
//
// Ein Ordner, eine Datei je Paket, abgearbeitet in Namensreihenfolge (= Ablagereihenfolge). Neu in
// 2.7 gegenüber der Warteschlange bis 2.6:
//   - Die Antwort entscheidet über OutboxPolicy: 429/503 und Netzfehler halten den Postausgang an
//     (mit Retry-After bzw. wachsender Pause), statt das Paket zu verwerfen.
//   - Die Pause steht in einer Zustandsdatei — auch ein Lauf als geplante Aufgabe (jeder Lauf ein
//     neuer Prozess) hält sich daran und fragt nicht alle fünf Minuten gegen eine Bremse an.
//   - Die Reihenfolge bleibt: gesendet wird nur, was vorne steht. Scheitert das vorderste Paket
//     vorübergehend, wartet alles dahinter.
//   - Ergebnisse von Befehlen tragen die Befehls-ID im Dateinamen; die resultId steckt im Paket,
//     der Server dedupliziert eine Wiederholung.
//
// Bewusst ohne Plattformabhängigkeit (keine Registry, kein DPAPI): die Tests laufen unter Linux.
internal sealed class Outbox
{
    public sealed record Item(string File, string Kind, string Key, string Body);
    public sealed record SendResult(int Status, TimeSpan? RetryAfter = null);
    public sealed record FlushResult(int Sent, int Dropped, int Remaining, OutboxDecision? Stopped, DateTime? NextAttemptUtc);

    private const string StateFileName = "state.dat";
    private static readonly Regex KeyPattern = new("^[A-Za-z0-9-]{1,64}$", RegexOptions.Compiled);
    private static long _seq;

    private readonly string _dir;
    private readonly int _maxItems;
    private readonly Func<DateTime> _clock;
    private readonly Action<string> _log;
    private readonly object _gate = new();

    public Outbox(string dir, int maxItems, Func<DateTime>? clock = null, Action<string>? log = null)
    {
        _dir = dir;
        _maxItems = Math.Max(1, maxItems);
        _clock = clock ?? (() => DateTime.UtcNow);
        _log = log ?? (_ => { });
    }

    public string Directory => _dir;

    // kind: metrics | inventory | result. key: Befehls-ID bei Ergebnissen, sonst leer.
    public void Add(string kind, string body, string key = "")
    {
        if (!Regex.IsMatch(kind, "^[a-z]{1,20}$")) throw new ArgumentException("kind");
        if (key.Length > 0 && !KeyPattern.IsMatch(key)) throw new ArgumentException("key");
        lock (_gate)
        {
            System.IO.Directory.CreateDirectory(_dir);
            // Zeitstempel + laufende Nummer: auch zwei Pakete in derselben Millisekunde behalten
            // ihre Reihenfolge.
            var seq = Interlocked.Increment(ref _seq) % 1_000_000;
            var name = $"{_clock():yyyyMMdd-HHmmssfff}-{seq:D6}-{kind}{(key.Length > 0 ? "-" + key : "")}.json";
            File.WriteAllText(Path.Combine(_dir, name), body, new UTF8Encoding(false));
            Trim();
        }
    }

    public IReadOnlyList<Item> Pending()
    {
        lock (_gate) return PendingUnlocked();
    }

    public int Count() => Pending().Count;

    public RetryState State
    {
        get { lock (_gate) return LoadState(); }
    }

    // Ist der nächste Versuch schon dran? (Pause aus Retry-After/Backoff)
    public bool Due() => State.Due(_clock());

    public async Task<FlushResult> FlushAsync(Func<Item, Task<SendResult>> send, bool ignorePause = false)
    {
        var sent = 0;
        var dropped = 0;
        RetryState state;
        lock (_gate) state = LoadState();
        if (!ignorePause && !state.Due(_clock()))
            return new FlushResult(0, 0, Count(), null, state.NextAttemptUtc);

        foreach (var item in Pending())
        {
            SendResult r;
            try { r = await send(item); }
            catch (Exception ex) { r = new SendResult(0); _log($"Postausgang: {ex.Message}"); }

            var decision = OutboxPolicy.Classify(r.Status);
            switch (decision)
            {
                case OutboxDecision.Sent:
                    Delete(item.File);
                    sent++;
                    if (state.Failures > 0) { state.Success(); SaveState(state); }
                    continue;
                case OutboxDecision.Drop:
                    _log($"Postausgang: {Path.GetFileName(item.File)} endgültig abgelehnt (HTTP {r.Status}), verworfen");
                    Delete(item.File);
                    dropped++;
                    continue;
                default:
                    var delay = OutboxPolicy.Delay(decision, r.RetryAfter, state.Failures + 1);
                    state.Failure(_clock(), delay, r.Status == 0 ? "keine Verbindung" : $"HTTP {r.Status}");
                    SaveState(state);
                    _log($"Postausgang angehalten (HTTP {r.Status}{(r.RetryAfter is { } ra ? $", Retry-After {ra.TotalSeconds:0} s" : "")}) — nächster Versuch in {delay.TotalSeconds:0} s");
                    return new FlushResult(sent, dropped, Count(), decision, state.NextAttemptUtc);
            }
        }
        return new FlushResult(sent, dropped, Count(), null, null);
    }

    // Eine gerade eben gescheiterte Direktzustellung (nicht aus dem Postausgang) meldet ihre
    // Antwort hier, damit dieselbe Pause gilt — sonst fragte der nächste Lauf sofort wieder an.
    public void NoteFailure(SendResult r)
    {
        var decision = OutboxPolicy.Classify(r.Status);
        if (decision is OutboxDecision.Sent or OutboxDecision.Drop) return;
        lock (_gate)
        {
            var state = LoadState();
            var delay = OutboxPolicy.Delay(decision, r.RetryAfter, state.Failures + 1);
            state.Failure(_clock(), delay, r.Status == 0 ? "keine Verbindung" : $"HTTP {r.Status}");
            SaveState(state);
        }
    }

    public void ResetPause()
    {
        lock (_gate)
        {
            var s = LoadState();
            if (s.Failures == 0 && s.NextAttemptUtc is null) return;
            s.Success();
            SaveState(s);
        }
    }

    // --- intern -----------------------------------------------------------------------------

    private IReadOnlyList<Item> PendingUnlocked()
    {
        if (!System.IO.Directory.Exists(_dir)) return Array.Empty<Item>();
        var list = new List<Item>();
        foreach (var file in System.IO.Directory.GetFiles(_dir, "*.json").OrderBy(f => Path.GetFileName(f), StringComparer.Ordinal))
        {
            var name = Path.GetFileNameWithoutExtension(file);
            var (kind, key) = ParseName(name);
            string body;
            try { body = File.ReadAllText(file); }
            catch { continue; }   // gerade gesperrt — beim nächsten Mal
            list.Add(new Item(file, kind, key, body));
        }
        return list;
    }

    // Namen aus 2.6 ("yyyyMMdd-HHmmssfff-metrics") und ab 2.7
    // ("yyyyMMdd-HHmmssfff-nnnnnn-result-<id>") gleichermaßen.
    internal static (string Kind, string Key) ParseName(string name)
    {
        foreach (var kind in new[] { "result", "inventory", "metrics" })
        {
            var marker = "-" + kind;
            var i = name.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
            if (i < 0) continue;
            var rest = name[(i + marker.Length)..];
            var key = rest.StartsWith('-') ? rest[1..] : "";
            return (kind, KeyPattern.IsMatch(key) ? key : "");
        }
        return ("metrics", "");
    }

    // Läuft die Störung länger, als der Postausgang fasst, fallen zuerst die ältesten Messwerte
    // weg (Kap. 105: bei voller Queue zuerst Bulk-Monitoring). Ergebnisse und Inventar erst, wenn
    // gar keine Messwerte mehr zu opfern sind.
    private void Trim()
    {
        var files = System.IO.Directory.GetFiles(_dir, "*.json").OrderBy(f => Path.GetFileName(f), StringComparer.Ordinal).ToList();
        var excess = files.Count - _maxItems;
        if (excess <= 0) return;
        var victims = files.Where(f => ParseName(Path.GetFileNameWithoutExtension(f)).Kind == "metrics").Take(excess).ToList();
        if (victims.Count < excess) victims.AddRange(files.Except(victims).Take(excess - victims.Count));
        foreach (var f in victims) Delete(f);
        _log($"Postausgang voll ({_maxItems}): {victims.Count} älteste Pakete verworfen");
    }

    private RetryState LoadState()
    {
        try
        {
            var path = Path.Combine(_dir, StateFileName);
            return File.Exists(path) ? RetryState.Parse(File.ReadAllText(path)) : new RetryState();
        }
        catch
        {
            return new RetryState();
        }
    }

    private void SaveState(RetryState state)
    {
        try
        {
            System.IO.Directory.CreateDirectory(_dir);
            File.WriteAllText(Path.Combine(_dir, StateFileName), state.Serialize(), new UTF8Encoding(false));
        }
        catch (Exception ex)
        {
            _log($"Postausgang: Zustand nicht speicherbar — {ex.Message}");
        }
    }

    private static void Delete(string file)
    {
        try { File.Delete(file); } catch { }
    }
}
