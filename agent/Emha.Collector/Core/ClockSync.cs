namespace Emha.Collector.Core;

// Die Uhr des Servers als Maßstab (Agent 2.7, Tiefen-Audit A8 P1-5/P1-8).
//
// Ablaufzeiten von Befehlen (expiresAt) setzt der Server nach SEINER Uhr. Geht die Uhr des Geräts
// zehn Minuten vor (Notebook nach Wochen im Schrank, kaputte CMOS-Batterie, VM ohne Zeitsync),
// hielt der Agent bis 2.6 jeden Neustart-Befehl (10 Minuten gültig) für abgelaufen und führte ihn
// nie aus — ohne dass irgendwo stand, warum.
//
// Der Heartbeat liefert serverTime. Versatz = serverTime − Mitte aus Sende- und Empfangszeit (die
// Laufzeit der Anfrage fällt damit zur Hälfte heraus). Vorzeichen wie serverseitig
// (lib/clock-skew.js): positiv = die Uhr des Agenten geht NACH.
internal sealed class ClockSync
{
    // Antworten, die länger als das unterwegs waren, taugen nicht als Messung.
    public static readonly TimeSpan MaxRoundTrip = TimeSpan.FromSeconds(30);

    private readonly object _gate = new();
    private TimeSpan? _offset;

    public TimeSpan? Offset { get { lock (_gate) return _offset; } }

    // Ganze Sekunden für den Heartbeat (clockOffsetSeconds); null solange unbekannt.
    public int? OffsetSeconds
    {
        get { lock (_gate) return _offset is { } o ? (int)Math.Round(o.TotalSeconds) : null; }
    }

    // true = Messung übernommen.
    public bool Update(string? serverTimeIso, DateTime sentUtc, DateTime receivedUtc)
    {
        if (string.IsNullOrWhiteSpace(serverTimeIso) || serverTimeIso.Length > 40) return false;
        if (!DateTime.TryParse(serverTimeIso, System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var server))
            return false;
        var rtt = receivedUtc - sentUtc;
        if (rtt < TimeSpan.Zero || rtt > MaxRoundTrip) return false;
        var mid = sentUtc + TimeSpan.FromTicks(rtt.Ticks / 2);
        lock (_gate) _offset = server - mid;
        return true;
    }

    // Jetzt nach der Uhr des Servers (ohne Messung: die eigene Uhr).
    public DateTime ServerNow(DateTime localUtc)
    {
        lock (_gate) return _offset is { } o ? localUtc + o : localUtc;
    }

    public bool IsExpired(DateTime? expiresAtUtc, DateTime localUtc) =>
        expiresAtUtc is { } due && due < ServerNow(localUtc);

    // Seit 2.8, für die Signaturprüfung: der Versatz kommt unsigniert vom Server. Ein übernommener
    // Server soll damit nicht beliebig alte signierte Befehle wieder gültig machen können — er darf
    // die Uhr für Signaturen höchstens um diese Spanne verschieben. Eine Geräteuhr, die weiter
    // daneben liegt, lässt signierte Befehle als abgelaufen scheitern, bis sie stimmt.
    public static readonly TimeSpan SignatureMaxSkew = TimeSpan.FromHours(24);

    public DateTime BoundedServerNow(DateTime localUtc, TimeSpan maxSkew)
    {
        lock (_gate)
        {
            if (_offset is not { } o) return localUtc;
            var bounded = o < -maxSkew ? -maxSkew : o > maxSkew ? maxSkew : o;
            return localUtc + bounded;
        }
    }

    // Für Meldungen an Menschen: "geht 12 min vor" / "geht 3 h nach".
    public static string Describe(int? offsetSeconds)
    {
        if (offsetSeconds is not { } s || Math.Abs(s) < 60) return "stimmt";
        var dir = s > 0 ? "nach" : "vor";
        var abs = Math.Abs(s);
        return abs < 3600 ? $"geht {abs / 60} min {dir}" : $"geht {abs / 3600.0:0.#} h {dir}";
    }
}
