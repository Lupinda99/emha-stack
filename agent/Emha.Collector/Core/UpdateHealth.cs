namespace Emha.Collector.Core;

// Gesundheitsprüfung nach einem Selbstupdate (Updater.HealthyAsync): hat sich der NEUE Dienst nach
// dem Start der Installation gemeldet?
//
// Bis 2.9 verglich der Updater den Zeitstempel der Statusdatei (UTC, Config.WriteStatus) mit
// DateTime.Now (Ortszeit). Östlich von UTC lag "jetzt" damit Stunden in der Zukunft, die Prüfung
// schlug immer fehl und jedes Update wäre zurückgerollt worden (Audit-Nachprüfung 2026-12-02, K14).
// Hier wird ausschließlich in UTC verglichen, gleich welche Art (Kind) die Werte tragen.
internal static class UpdateHealth
{
    // Die Uhr im Status darf dem Start der Installation um diese Spanne vorausgehen (Rundung).
    public static readonly TimeSpan Tolerance = TimeSpan.FromSeconds(5);

    public static bool StatusIsFresh(bool statusOk, DateTime statusAt, DateTime fileWrittenUtc, DateTime sinceUtc)
    {
        if (!statusOk) return false;
        var since = Utc(sinceUtc);
        return Utc(fileWrittenUtc) > since && Utc(statusAt) > since - Tolerance;
    }

    // Unspecified gilt als UTC: so schreibt und liest der Agent seine Statusdatei.
    private static DateTime Utc(DateTime t) =>
        t.Kind == DateTimeKind.Local ? t.ToUniversalTime() : DateTime.SpecifyKind(t, DateTimeKind.Utc);
}
