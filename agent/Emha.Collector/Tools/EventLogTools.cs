using System.Diagnostics.Eventing.Reader;
using System.Runtime.Versioning;
using System.Security;
using System.Text;

namespace Emha.Collector.Tools;

// Ereignisanzeige (Masterplan Kap. 85): auf Abruf lesen, gefiltert nach Protokoll, Stufe,
// Ereignis-ID, Quelle, Zeitraum und Text. Kein Dauerstrom in die zentrale Datenbank — was hier
// gelesen wird, ist eine Momentaufnahme für den Techniker und wird nach einem Tag geleert.
[SupportedOSPlatform("windows")]
internal static class EventLogTools
{
    public static CommandRunner.Outcome ListLogs()
    {
        var items = new List<Dictionary<string, object?>>();
        using var session = new EventLogSession();
        foreach (var name in session.GetLogNames())
        {
            try
            {
                var info = session.GetLogInformation(name, PathType.LogName);
                var count = info.RecordCount ?? 0;
                // Leere Protokolle (Hunderte unter Microsoft-Windows-*) machen die Liste unbrauchbar.
                if (count == 0) continue;
                items.Add(new()
                {
                    ["name"] = name,
                    ["records"] = count,
                    ["lastWrite"] = info.LastWriteTime?.ToUniversalTime().ToString("o") ?? "",
                });
            }
            catch
            {
                // Manche Protokolle sind selbst für SYSTEM nicht lesbar (Security auf einem DC mit
                // eigener Richtlinie). Nicht anzeigen statt die ganze Liste scheitern zu lassen.
            }
        }
        // Die üblichen drei zuerst, dann alphabetisch.
        string[] top = { "System", "Application", "Security" };
        items.Sort((a, b) =>
        {
            var ia = Array.IndexOf(top, (string?)a["name"]); var ib = Array.IndexOf(top, (string?)b["name"]);
            if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia).CompareTo(ib < 0 ? 99 : ib);
            return string.Compare((string?)a["name"], (string?)b["name"], StringComparison.OrdinalIgnoreCase);
        });
        return new CommandRunner.Outcome(true, 0, $"{items.Count} Protokolle mit Einträgen", new { logs = items });
    }

    public static CommandRunner.Outcome Query(string log, string level, int? eventId, string source, string text, int sinceHours, int max, CancellationToken ct)
    {
        var xpath = BuildXPath(level, eventId, source, sinceHours);
        var query = new EventLogQuery(log, PathType.LogName, xpath) { ReverseDirection = true };
        var items = new List<Dictionary<string, object?>>();
        var scanned = 0;
        // Obergrenze für die Textsuche: FormatDescription() ist teuer (lädt die Meldungs-DLL des
        // Anbieters). Wer in 20 000 Ereignissen nach einem Wort sucht, bekommt die ersten Treffer
        // aus den neuesten 5000 und einen Hinweis.
        const int scanLimit = 5000;
        using var reader = new EventLogReader(query);
        for (EventRecord? rec = reader.ReadEvent(); rec is not null; rec = reader.ReadEvent())
        {
            using (rec)
            {
                ct.ThrowIfCancellationRequested();
                scanned++;
                var message = Describe(rec);
                if (text.Length > 0 && message.IndexOf(text, StringComparison.OrdinalIgnoreCase) < 0) {
                    if (scanned >= scanLimit) break;
                    continue;
                }
                items.Add(new()
                {
                    ["time"] = rec.TimeCreated?.ToUniversalTime().ToString("o") ?? "",
                    ["level"] = LevelName(rec.Level),
                    ["id"] = rec.Id,
                    ["source"] = rec.ProviderName ?? "",
                    ["task"] = SafeTask(rec),
                    ["user"] = rec.UserId?.Value ?? "",
                    ["recordId"] = rec.RecordId,
                    ["message"] = message.Length > 2000 ? message[..2000] + "…" : message,
                });
                if (items.Count >= max || scanned >= scanLimit) break;
            }
        }
        var note = scanned >= scanLimit && text.Length > 0 ? $" (Textsuche in den neuesten {scanLimit} Ereignissen)" : "";
        return new CommandRunner.Outcome(true, 0, $"{items.Count} Ereignisse aus {log}{note}", new { events = items, log, truncated = items.Count >= max });
    }

    // XPath der Ereignisanzeige. Alle Werte kommen aus der Parameterprüfung (Zahlen, feste
    // Stufen); die Quelle ist das einzige freie Textfeld und wird hier für XPath maskiert.
    internal static string BuildXPath(string level, int? eventId, string source, int sinceHours)
    {
        var parts = new List<string>();
        var levels = level switch
        {
            "critical" => "Level=1",
            "error" => "(Level=1 or Level=2)",
            "warning" => "(Level=1 or Level=2 or Level=3)",
            "info" => "(Level=0 or Level=4)",
            _ => "",
        };
        if (levels.Length > 0) parts.Add(levels);
        if (eventId is int id) parts.Add($"EventID={id}");
        if (source.Length > 0) parts.Add($"Provider[@Name={XPathLiteral(source)}]");
        if (sinceHours > 0) parts.Add($"TimeCreated[timediff(@SystemTime) <= {(long)sinceHours * 3600 * 1000}]");
        return parts.Count == 0 ? "*" : $"*[System[{string.Join(" and ", parts)}]]";
    }

    // XPath 1.0 kennt kein Escape im String — ein Wert mit beiden Anführungszeichen muss über
    // concat() zusammengesetzt werden.
    internal static string XPathLiteral(string value)
    {
        if (!value.Contains('\'')) return $"'{value}'";
        if (!value.Contains('"')) return $"\"{value}\"";
        var sb = new StringBuilder("concat(");
        var pieces = value.Split('\'');
        for (var i = 0; i < pieces.Length; i++)
        {
            if (i > 0) sb.Append(", \"'\", ");
            sb.Append('\'').Append(pieces[i]).Append('\'');
        }
        return sb.Append(')').ToString();
    }

    private static string Describe(EventRecord rec)
    {
        try
        {
            var s = rec.FormatDescription();
            if (!string.IsNullOrWhiteSpace(s)) return s.Trim();
        }
        catch { }
        // Ohne Meldungs-DLL (Anbieter deinstalliert) bleiben nur die Rohwerte — besser als nichts.
        try { return string.Join(" | ", rec.Properties.Select(p => p.Value?.ToString() ?? "")); }
        catch { return ""; }
    }

    private static string SafeTask(EventRecord rec)
    {
        try { return rec.TaskDisplayName ?? ""; } catch { return ""; }
    }

    private static string LevelName(byte? level) => level switch
    {
        1 => "critical", 2 => "error", 3 => "warning", 5 => "verbose", _ => "info",
    };
}
