namespace Emha.Collector.Core;

// Was eine Antwort des Servers für ein Paket aus dem Postausgang bedeutet (Agent 2.7, P1-8).
//
// Bis 2.6 galt: jede 4xx-Antwort heißt „wird nie angenommen", also verwerfen. Das war für 429
// (zu viele Anfragen) falsch — ausgerechnet beim Nachreichen nach einer Störung, wenn hunderte
// Pakete Schlag auf Schlag kommen, hat der Server gebremst und der Agent hat daraufhin seine
// Messwerte weggeworfen (agent-api.js, ENDPOINT_LIMITS). Ab 2.7:
//
//   2xx                         gesendet
//   0 (kein Netz), 408, 425,    später erneut — Retry-After des Servers gilt, sonst wachsende
//   429, 5xx                    Pause; der Postausgang hält an (Reihenfolge bleibt)
//   401, 403, 410               anhalten, NICHT verwerfen: das Credential ist gerade ungültig
//                               (Rotation, Wiederherstellung des Servers) oder der Kunde ruht —
//                               die Daten sind trotzdem richtig und kommen, sobald es wieder geht
//   übrige 4xx (400, 404, 409,  verwerfen: dieses Paket wird nie angenommen (kaputt, zu groß,
//   413, 422 …)                 Befehl unbekannt oder schon abgeschlossen)
internal enum OutboxDecision { Sent, Retry, Hold, Drop }

internal static class OutboxPolicy
{
    public static readonly TimeSpan FirstRetry = TimeSpan.FromSeconds(30);
    public static readonly TimeSpan MaxRetry = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan HoldDelay = TimeSpan.FromHours(1);
    // Ein Retry-After jenseits davon ist ein Fehler oder ein Angriff — nie länger warten.
    public static readonly TimeSpan MaxRetryAfter = TimeSpan.FromHours(6);

    public static OutboxDecision Classify(int status)
    {
        if (status is >= 200 and < 300) return OutboxDecision.Sent;
        if (status is 0 or 408 or 425 or 429 || status >= 500) return OutboxDecision.Retry;
        if (status is 401 or 403 or 410) return OutboxDecision.Hold;
        if (status is >= 400 and < 500) return OutboxDecision.Drop;
        return OutboxDecision.Retry;   // 1xx/3xx: unerwartet, im Zweifel behalten
    }

    // Pause bis zum nächsten Versuch. failures zählt einschließlich des gerade gescheiterten.
    public static TimeSpan Delay(OutboxDecision decision, TimeSpan? retryAfter, int failures, Random? rnd = null)
    {
        if (decision == OutboxDecision.Hold) return HoldDelay;
        if (retryAfter is { } ra && ra > TimeSpan.Zero)
            return ra > MaxRetryAfter ? MaxRetryAfter : ra < TimeSpan.FromSeconds(1) ? TimeSpan.FromSeconds(1) : ra;
        return Backoff.Next(failures, FirstRetry, MaxRetry, 0.2, rnd);
    }

    // Retry-After als Sekunden ("120") oder HTTP-Datum. null, wenn nicht lesbar.
    public static TimeSpan? ParseRetryAfter(string? header, DateTime nowUtc)
    {
        if (string.IsNullOrWhiteSpace(header)) return null;
        var h = header.Trim();
        if (int.TryParse(h, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var s))
            return TimeSpan.FromSeconds(s);
        if (DateTime.TryParse(h, System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var at))
        {
            var d = at - nowUtc;
            return d > TimeSpan.Zero ? d : TimeSpan.Zero;
        }
        return null;
    }
}
