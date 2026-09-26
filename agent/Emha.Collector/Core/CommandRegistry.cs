namespace Emha.Collector.Core;

// Welche Befehle dieser Agent gerade kennt, und welche davon abgebrochen werden sollen
// (CANCEL_COMMAND, Agent 2.7, Tiefen-Audit A8 Szenario 15 / P1-8).
//
// Ein Befehl ist hier ab der Zustellung eingetragen — auch solange er in der Job-Spur noch auf
// seinen Vorgänger wartet. Ein Abbruch in dieser Zeit verhindert den Start ganz. Läuft er schon,
// bricht der Abbruch sein CancellationToken und ruft kill auf: das beendet auf Windows das
// Job-Objekt des Befehls und damit seinen ganzen Prozessbaum (ProcessJobs.cs).
internal sealed class CommandRegistry
{
    public enum CancelOutcome { Unknown, Pending, Running, AlreadyRequested }

    private sealed class Entry
    {
        public bool Started;
        public bool CancelRequested;
        public string RequestedBy = "";
        public CancellationTokenSource? Cts;
        public Action? Kill;
    }

    private readonly object _gate = new();
    private readonly Dictionary<string, Entry> _entries = new(StringComparer.OrdinalIgnoreCase);

    public void Register(string id)
    {
        lock (_gate) if (!_entries.ContainsKey(id)) _entries[id] = new Entry();
    }

    // Beim Start: Abbruchquelle und Tötungsfunktion hinterlegen. false = schon abgebrochen, nicht
    // starten.
    public bool Start(string id, CancellationTokenSource cts, Action? kill)
    {
        lock (_gate)
        {
            if (!_entries.TryGetValue(id, out var e)) _entries[id] = e = new Entry();
            if (e.CancelRequested) return false;
            e.Started = true;
            e.Cts = cts;
            e.Kill = kill;
            return true;
        }
    }

    public CancelOutcome RequestCancel(string id, string requestedBy = "")
    {
        Action? kill;
        CancellationTokenSource? cts;
        lock (_gate)
        {
            if (!_entries.TryGetValue(id, out var e)) return CancelOutcome.Unknown;
            if (e.CancelRequested) return CancelOutcome.AlreadyRequested;
            e.CancelRequested = true;
            e.RequestedBy = requestedBy;
            if (!e.Started) return CancelOutcome.Pending;
            kill = e.Kill;
            cts = e.Cts;
        }
        // Außerhalb der Sperre: kill wartet auf das Betriebssystem.
        try { cts?.Cancel(); } catch (ObjectDisposedException) { }
        try { kill?.Invoke(); } catch { }
        return CancelOutcome.Running;
    }

    public bool IsCancelled(string id)
    {
        lock (_gate) return _entries.TryGetValue(id, out var e) && e.CancelRequested;
    }

    public string RequestedBy(string id)
    {
        lock (_gate) return _entries.TryGetValue(id, out var e) ? e.RequestedBy : "";
    }

    public void Remove(string id)
    {
        lock (_gate) _entries.Remove(id);
    }

    public int Count
    {
        get { lock (_gate) return _entries.Count; }
    }
}
