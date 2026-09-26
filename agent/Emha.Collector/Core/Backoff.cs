namespace Emha.Collector.Core;

// Wartezeiten zwischen Wiederholungen (Agent 2.7, Tiefen-Audit A8 P1-8).
//
// Plattformneutral und ohne Seiteneffekte — die Tests (Emha.Collector.Tests) laufen unter Linux.
// Exponentiell mit Deckel und Streuung: 3000 Geräte, die nach einem Serverausfall gleichzeitig
// zurückkommen, sollen nicht im Gleichtakt wiederholen (Kap. 102).
internal static class Backoff
{
    // failures = Zahl der bisherigen Fehlschläge in Folge (1 = erster Fehlschlag).
    // Ergebnis: first * 2^(failures-1), höchstens max, dann ±jitter (Anteil, 0.2 = ±20 %).
    public static TimeSpan Next(int failures, TimeSpan first, TimeSpan max, double jitter = 0.2, Random? rnd = null)
    {
        if (failures < 1) failures = 1;
        var factor = Math.Pow(2, Math.Min(failures - 1, 30));
        var seconds = Math.Min(first.TotalSeconds * factor, max.TotalSeconds);
        if (jitter > 0)
        {
            var r = (rnd ?? Random.Shared).NextDouble() * 2 - 1;   // -1 … 1
            seconds *= 1 + r * jitter;
        }
        return TimeSpan.FromSeconds(Math.Max(1, seconds));
    }

    // Registrierung nachholen (--setup gescheitert): 1, 2, 4 … höchstens 60 Minuten. Ein
    // Retry-After des Servers (Ratenbremse beim Massen-Rollout) verlängert, nie über eine Stunde.
    public static readonly TimeSpan EnrollFirst = TimeSpan.FromMinutes(1);
    public static readonly TimeSpan EnrollMax = TimeSpan.FromHours(1);

    public static TimeSpan Enrollment(int failures, TimeSpan? retryAfter = null, Random? rnd = null)
    {
        var d = Next(failures, EnrollFirst, EnrollMax, 0.2, rnd);
        if (retryAfter is { } ra && ra > d) d = ra;
        return d > EnrollMax ? EnrollMax : d;
    }
}

// Zustand einer Wiederholung, der auch einen Prozessneustart überlebt (geplante Aufgabe = jeder
// Lauf ein neuer Prozess). Serialisiert als eine Zeile "failures;nextAttemptUtc".
internal sealed class RetryState
{
    public int Failures { get; private set; }
    public DateTime? NextAttemptUtc { get; private set; }
    public string LastError { get; private set; } = "";

    public bool Due(DateTime nowUtc) => NextAttemptUtc is not { } next || nowUtc >= next;

    public void Success()
    {
        Failures = 0;
        NextAttemptUtc = null;
        LastError = "";
    }

    public void Failure(DateTime nowUtc, TimeSpan delay, string error = "")
    {
        Failures++;
        NextAttemptUtc = nowUtc + delay;
        LastError = error.Length > 300 ? error[..300] : error;
    }

    public string Serialize() =>
        $"{Failures};{(NextAttemptUtc is { } n ? n.ToString("o") : "")};{LastError.Replace(";", ",").Replace("\n", " ").Replace("\r", " ")}";

    public static RetryState Parse(string? text)
    {
        var s = new RetryState();
        if (string.IsNullOrWhiteSpace(text)) return s;
        var parts = text.Trim().Split(';', 3);
        if (parts.Length > 0 && int.TryParse(parts[0], out var f) && f >= 0) s.Failures = Math.Min(f, 1000);
        if (parts.Length > 1 && DateTime.TryParse(parts[1], null, System.Globalization.DateTimeStyles.RoundtripKind, out var n))
            s.NextAttemptUtc = n.ToUniversalTime();
        if (parts.Length > 2) s.LastError = parts[2];
        return s;
    }
}
