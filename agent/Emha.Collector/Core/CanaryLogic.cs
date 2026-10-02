using System.Globalization;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Emha.Collector.Core;

// Köderdateien (Agent 2.8): der plattformneutrale Teil — Richtlinie lesen, Dateien erzeugen,
// Zustand merken, Auslösung bewerten, Meldungen bündeln. Die Überwachung selbst
// (FileSystemWatcher, Restart-Manager, Isolation) steht in Tools/CanaryTools.cs.
//
// Idee: ein paar unauffällige Dateien mit verlockenden Namen in den Dokumenten. Kein Mensch hat
// einen Grund, sie zu ändern; eine Verschlüsselungssoftware fasst sie als erste an ("!" sortiert
// nach vorn). Ändert, verschiebt oder löscht etwas eine davon, ist das ein starkes Signal.

// Richtlinienblock "canary" (Heartbeat → Policy). Ablehnend gelesen: was nicht passt, fällt auf
// den sicheren Wert zurück (aus bzw. nur melden).
internal sealed record CanaryConfig(
    bool Enabled,
    string Action,
    int Count,
    IReadOnlyList<string> Paths,
    int IsolateDelaySeconds,
    IReadOnlyList<string> AllowHosts,
    int DeadmanHours)
{
    public const int MaxCount = 6;
    public const int MaxPaths = 10;
    public static readonly CanaryConfig Off = new(false, "alert", 3, Array.Empty<string>(), 0, Array.Empty<string>(), 24);

    public bool Isolate => Enabled && Action == "isolate";

    private static readonly Regex HostRe = new("^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$", RegexOptions.CultureInvariant);
    private static readonly Regex Ipv4Re = new(@"^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$", RegexOptions.CultureInvariant);

    public static CanaryConfig Parse(JsonElement e)
    {
        if (e.ValueKind != JsonValueKind.Object) return Off;
        var enabled = e.TryGetProperty("enabled", out var en) && en.ValueKind == JsonValueKind.True;
        var action = e.TryGetProperty("action", out var a) && a.ValueKind == JsonValueKind.String && a.GetString() == "isolate" ? "isolate" : "alert";
        var count = Int(e, "count", 3, 1, MaxCount);
        var paths = new List<string>();
        if (e.TryGetProperty("paths", out var ps) && ps.ValueKind == JsonValueKind.Array)
        {
            foreach (var p in ps.EnumerateArray())
            {
                if (paths.Count >= MaxPaths) break;
                if (p.ValueKind == JsonValueKind.String && ValidPath(p.GetString()) is { } ok && !paths.Contains(ok, StringComparer.OrdinalIgnoreCase)) paths.Add(ok);
            }
        }
        var hosts = new List<string>();
        if (e.TryGetProperty("allowHosts", out var hs) && hs.ValueKind == JsonValueKind.Array)
        {
            foreach (var h in hs.EnumerateArray())
            {
                if (hosts.Count >= 10) break;
                var s = h.ValueKind == JsonValueKind.String ? (h.GetString() ?? "").Trim().ToLowerInvariant() : "";
                if ((HostRe.IsMatch(s) || Ipv4Re.IsMatch(s)) && !hosts.Contains(s)) hosts.Add(s);
            }
        }
        return new(enabled, action, count, paths, Int(e, "isolateDelaySeconds", 0, 0, 900), hosts, Int(e, "deadmanHours", 24, 0, 168));
    }

    // Absoluter lokaler Pfad (Laufwerk) oder einer, der mit %VARIABLE% beginnt (wird auf dem Gerät
    // aufgelöst und dann noch einmal geprüft). Keine Freigaben, keine Platzhalter, kein "..".
    public static string? ValidPath(string? raw)
    {
        var p = (raw ?? "").Trim().TrimEnd('\\');
        if (p.Length is < 3 or > 240) return null;
        if (p.Any(c => c < 0x20 || "*?\"<>|".Contains(c))) return null;
        if (p.Replace('/', '\\').Split('\\').Any(seg => seg == "..")) return null;
        if (Regex.IsMatch(p, @"^[A-Za-z]:\\", RegexOptions.CultureInvariant)) return p;
        if (Regex.IsMatch(p, @"^%[A-Za-z_][A-Za-z0-9_]{0,40}%(\\|$)", RegexOptions.CultureInvariant)) return p;
        return null;
    }

    private static int Int(JsonElement e, string name, int fallback, int min, int max) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var i) && i >= min && i <= max ? i : fallback;

    // Für den Vergleich „hat sich die Richtlinie geändert?".
    public string Fingerprint => $"{Enabled}|{Action}|{Count}|{string.Join(";", Paths)}|{IsolateDelaySeconds}|{string.Join(";", AllowHosts)}|{DeadmanHours}";
}

// Vorlagen und Inhalte. Namen plausibel, Inhalt zufällig, aber gültig: Office öffnet die Dateien,
// eine CSV ist eine CSV. Keine echten Personen, keine echten Zugangsdaten.
internal static class CanaryFiles
{
    public sealed record Template(string Name, string Kind);

    public static readonly Template[] Templates =
    {
        new("!Archiv_Rechnungen_2023.xlsx", "xlsx"),
        new("Zugangsdaten_alt.docx", "docx"),
        new("Backup_Kundenliste.csv", "csv"),
        new("!Buchhaltung_Export_2024.xlsx", "xlsx"),
        new("Vertraege_Uebersicht.docx", "docx"),
        new("Notizen_Server_alt.txt", "txt"),
    };

    // count Vorlagen in zufälliger Reihenfolge, deren Name im Ordner noch frei ist.
    public static List<Template> Pick(int count, Random rnd, Func<string, bool> nameFree) =>
        Templates.OrderBy(_ => rnd.Next()).Where(t => nameFree(t.Name)).Take(Math.Clamp(count, 1, CanaryConfig.MaxCount)).ToList();

    private static readonly string[] Firms =
    {
        "Nordlicht Bau GmbH", "Weber & Söhne KG", "Alpenblick Logistik AG", "Rheinufer Immobilien", "Sonnenhof Praxisgemeinschaft",
        "Hafenkante Handel GmbH", "Lindenhof Metallbau", "Seeblick Steuerkanzlei", "Bergwerk Elektro GmbH", "Feldmark Agrar eG",
    };
    private static readonly string[] Cities = { "Ulm", "Augsburg", "Kempten", "Memmingen", "Biberach", "Ravensburg", "Heidenheim", "Aalen" };

    public static byte[] Content(Template t, Random rnd) => t.Kind switch
    {
        "xlsx" => Xlsx(rnd),
        "docx" => Docx(t.Name.StartsWith("Zugangsdaten", StringComparison.Ordinal), rnd),
        "csv" => Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes(Csv(rnd))).ToArray(),
        _ => Encoding.UTF8.GetBytes(Txt(rnd)),
    };

    // Deutsches Zahlformat von Hand: der Agent läuft mit InvariantGlobalization, "de-DE" gibt es dort nicht.
    private static string Money(Random rnd) => (rnd.Next(12000, 980000) / 100.0).ToString("0.00", CultureInfo.InvariantCulture).Replace('.', ',');
    private static string Date(Random rnd, int year) => new DateTime(year, 1, 1).AddDays(rnd.Next(0, 364)).ToString("dd.MM.yyyy", CultureInfo.InvariantCulture);
    private static string Token(Random rnd, int len)
    {
        const string chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
        return new string(Enumerable.Range(0, len).Select(_ => chars[rnd.Next(chars.Length)]).ToArray());
    }

    private static string Csv(Random rnd)
    {
        var sb = new StringBuilder("Kundennummer;Firma;Ort;Umsatz 2023;Letzter Kontakt\r\n");
        for (var i = 0; i < rnd.Next(25, 60); i++)
            sb.Append($"K{rnd.Next(10000, 99999)};{Firms[rnd.Next(Firms.Length)]};{Cities[rnd.Next(Cities.Length)]};{Money(rnd)};{Date(rnd, 2023)}\r\n");
        return sb.ToString();
    }

    private static string Txt(Random rnd)
    {
        var sb = new StringBuilder("Notizen Server (alt, Stand 2022)\r\n\r\n");
        for (var i = 0; i < rnd.Next(6, 12); i++)
            sb.Append($"- {Date(rnd, 2022)}: SRV{rnd.Next(1, 9):00} {(rnd.Next(2) == 0 ? "Neustart nach Updates" : "Sicherung geprüft")}, Ticket {rnd.Next(1000, 9999)}\r\n");
        return sb.ToString();
    }

    // Minimale, gültige OOXML-Pakete (Word/Excel öffnen sie).
    private static byte[] Docx(bool credentials, Random rnd)
    {
        var lines = new List<string> { credentials ? "Zugangsdaten (alt, nicht mehr gültig)" : "Übersicht Verträge" };
        for (var i = 0; i < rnd.Next(6, 14); i++)
        {
            lines.Add(credentials
                ? $"{(rnd.Next(3) switch { 0 => "Router", 1 => "Portal", _ => "Kopierer" })} {Cities[rnd.Next(Cities.Length)]}: admin / {Token(rnd, 12)}"
                : $"{Firms[rnd.Next(Firms.Length)]} – Vertrag {rnd.Next(100, 999)}/{rnd.Next(18, 24)}, Laufzeit bis {Date(rnd, 2026)}");
        }
        var body = string.Concat(lines.Select(l => $"<w:p><w:r><w:t xml:space=\"preserve\">{Xml(l)}</w:t></w:r></w:p>"));
        return Zip(new()
        {
            ["[Content_Types].xml"] = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>",
            ["_rels/.rels"] = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>",
            ["word/document.xml"] = $"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{body}</w:body></w:document>",
        });
    }

    private static byte[] Xlsx(Random rnd)
    {
        var rows = new StringBuilder();
        string Cell(string col, int row, string text) => $"<c r=\"{col}{row}\" t=\"inlineStr\"><is><t>{Xml(text)}</t></is></c>";
        rows.Append($"<row r=\"1\">{Cell("A", 1, "Rechnung")}{Cell("B", 1, "Datum")}{Cell("C", 1, "Kunde")}{Cell("D", 1, "Betrag")}</row>");
        var n = rnd.Next(30, 80);
        for (var r = 2; r < n + 2; r++)
        {
            rows.Append($"<row r=\"{r}\">{Cell("A", r, $"RE-2023-{rnd.Next(1000, 9999)}")}{Cell("B", r, Date(rnd, 2023))}{Cell("C", r, Firms[rnd.Next(Firms.Length)])}" +
                        $"<c r=\"D{r}\"><v>{(rnd.Next(5000, 2500000) / 100.0).ToString("0.00", CultureInfo.InvariantCulture)}</v></c></row>");
        }
        const string ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        return Zip(new()
        {
            ["[Content_Types].xml"] = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/></Types>",
            ["_rels/.rels"] = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>",
            ["xl/workbook.xml"] = $"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><workbook xmlns=\"{ns}\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"Tabelle1\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>",
            ["xl/_rels/workbook.xml.rels"] = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/></Relationships>",
            ["xl/worksheets/sheet1.xml"] = $"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><worksheet xmlns=\"{ns}\"><sheetData>{rows}</sheetData></worksheet>",
        });
    }

    private static string Xml(string s) => s.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;");

    private static byte[] Zip(Dictionary<string, string> parts)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
        {
            foreach (var (name, xml) in parts)
            {
                var entry = zip.CreateEntry(name, CompressionLevel.Optimal);
                using var s = entry.Open();
                var bytes = new UTF8Encoding(false).GetBytes(xml);
                s.Write(bytes, 0, bytes.Length);
            }
        }
        return ms.ToArray();
    }

    public static string Sha256Hex(byte[] data) => Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant();
}

// Was der Agent über seine Köder weiß (ProgramData\…\canary.json). Ohne Reflection gelesen und
// geschrieben (keine Trimming-Warnungen im Agenten).
internal sealed class CanaryState
{
    public sealed class Entry
    {
        public string Path { get; set; } = "";
        public string Sha256 { get; set; } = "";
        public DateTime CreatedUtc { get; set; }
        public DateTime? TriggeredUtc { get; set; }
    }

    public List<Entry> Entries { get; } = new();
    // Wann der Agent zuletzt wegen eines Köders isoliert hat (nur Merker, aufgehoben wird vom Server).
    public DateTime? IsolatedUtc { get; set; }

    public Entry? Find(string path) => Entries.FirstOrDefault(e => string.Equals(e.Path, path, StringComparison.OrdinalIgnoreCase));

    public string Serialize()
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms, new JsonWriterOptions { Indented = true }))
        {
            w.WriteStartObject();
            w.WriteNumber("v", 1);
            if (IsolatedUtc is { } iso) w.WriteString("isolatedUtc", iso.ToString("o", CultureInfo.InvariantCulture));
            w.WriteStartArray("files");
            foreach (var e in Entries)
            {
                w.WriteStartObject();
                w.WriteString("path", e.Path);
                w.WriteString("sha256", e.Sha256);
                w.WriteString("createdUtc", e.CreatedUtc.ToString("o", CultureInfo.InvariantCulture));
                if (e.TriggeredUtc is { } t) w.WriteString("triggeredUtc", t.ToString("o", CultureInfo.InvariantCulture));
                w.WriteEndObject();
            }
            w.WriteEndArray();
            w.WriteEndObject();
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    public static CanaryState Parse(string? json)
    {
        var s = new CanaryState();
        if (string.IsNullOrWhiteSpace(json)) return s;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return s;
            if (TryTime(root, "isolatedUtc", out var iso)) s.IsolatedUtc = iso;
            if (!root.TryGetProperty("files", out var files) || files.ValueKind != JsonValueKind.Array) return s;
            foreach (var f in files.EnumerateArray())
            {
                if (f.ValueKind != JsonValueKind.Object) continue;
                var path = f.TryGetProperty("path", out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() ?? "" : "";
                var hash = f.TryGetProperty("sha256", out var h) && h.ValueKind == JsonValueKind.String ? h.GetString() ?? "" : "";
                if (path.Length == 0 || hash.Length != 64 || s.Find(path) is not null) continue;
                var e = new Entry { Path = path, Sha256 = hash };
                if (TryTime(f, "createdUtc", out var c)) e.CreatedUtc = c;
                if (TryTime(f, "triggeredUtc", out var t)) e.TriggeredUtc = t;
                s.Entries.Add(e);
                if (s.Entries.Count >= 200) break;
            }
        }
        catch (JsonException)
        {
            // Kaputter Zustand: neu anfangen. Vorhandene Köder findet der Agent dann nicht mehr als
            // seine wieder — er legt neue an und lässt die alten unberührt.
        }
        return s;
    }

    private static bool TryTime(JsonElement o, string name, out DateTime utc)
    {
        utc = default;
        return o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String && TrustList.TryTime(v.GetString(), out utc);
    }
}

internal enum CanaryEvent { None, Modified, Renamed, Deleted }

internal static class CanaryCheck
{
    // Ergebnis einer Hash-Prüfung (alle 60 s und nach jedem Dateisystem-Ereignis). Attribute und
    // Zugriffszeiten ändern den Hash nicht und lösen deshalb nie aus.
    public static CanaryEvent Evaluate(bool exists, bool unreadable, string? currentHash, string storedHash)
    {
        if (!exists) return CanaryEvent.Deleted;
        if (unreadable) return CanaryEvent.Modified;   // gesperrt — dauerhaft gesperrt heißt: jemand schreibt
        return string.Equals(currentHash, storedHash, StringComparison.OrdinalIgnoreCase) ? CanaryEvent.None : CanaryEvent.Modified;
    }

    // Ein ausgelöster Köder wird nach einer Stunde neu gelegt: ein Fehlalarm soll den Schutz nicht
    // dauerhaft abschalten, ein laufender Angriff ihn aber auch nicht im Minutentakt neu füttern.
    public static readonly TimeSpan RearmAfter = TimeSpan.FromHours(1);
    public static bool NeedsRearm(CanaryState.Entry e, DateTime nowUtc) => e.TriggeredUtc is { } t && nowUtc - t >= RearmAfter;

    public static string Word(CanaryEvent e) => e switch
    {
        CanaryEvent.Modified => "geändert",
        CanaryEvent.Renamed => "umbenannt oder verschoben",
        CanaryEvent.Deleted => "gelöscht",
        _ => "unverändert",
    };

    public static string Code(CanaryEvent e) => e switch
    {
        CanaryEvent.Modified => "modified",
        CanaryEvent.Renamed => "renamed",
        CanaryEvent.Deleted => "deleted",
        _ => "none",
    };
}

// Eigene Schreibvorgänge (Anlegen, Zeitstempel setzen, Entfernen) lösen keinen Alarm aus: der Pfad
// ist ein paar Sekunden lang ausgenommen.
internal sealed class OwnWriteGuard
{
    public static readonly TimeSpan Window = TimeSpan.FromSeconds(10);
    private readonly object _gate = new();
    private readonly Dictionary<string, DateTime> _until = new(StringComparer.OrdinalIgnoreCase);

    public void Register(string path, DateTime nowUtc)
    {
        lock (_gate) _until[path] = nowUtc + Window;
    }

    public bool IsOwn(string path, DateTime nowUtc)
    {
        lock (_gate)
        {
            if (!_until.TryGetValue(path, out var until)) return false;
            if (nowUtc <= until) return true;
            _until.Remove(path);
            return false;
        }
    }
}

// Wann aus einem Köder-Alarm eine Isolierung wird (Entscheidung 2026-10-02 Nr. 4: ein Fehlalarm darf
// kein Gerät vom Netz nehmen): erst wenn mindestens zwei VERSCHIEDENE Köder binnen zehn Minuten
// geändert oder umbenannt wurden. Eine Verschlüsselung trifft die drei Köder eines Ordners in
// Sekunden; ein Benutzer, der eine verlockende Datei öffnet und speichert, löst nur den Alarm aus.
// Löschen und Wegverschieben zählen nie (Ordnerumzug, OneDrive-Umleitung, gelöschtes Profil) —
// sie melden nur. Gibt es insgesamt nur einen Köder, genügt dessen Treffer.
internal sealed class CanaryIsolationGate
{
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(10);
    public const int Needed = 2;

    private readonly object _gate = new();
    private readonly List<(string Path, DateTime At)> _hits = new();

    public void Record(CanaryEvent what, string path, DateTime nowUtc)
    {
        if (what is not (CanaryEvent.Modified or CanaryEvent.Renamed)) return;
        lock (_gate) _hits.Add((path, nowUtc));
    }

    public int Distinct(DateTime nowUtc)
    {
        lock (_gate)
        {
            _hits.RemoveAll(h => nowUtc - h.At > Window);
            return _hits.Select(h => h.Path).Distinct(StringComparer.OrdinalIgnoreCase).Count();
        }
    }

    public bool Ready(DateTime nowUtc, int totalCanaries) => Distinct(nowUtc) >= Math.Clamp(totalCanaries, 1, Needed);
}

// Höchstens eine Meldung je Minute; was dazwischen auslöst, wird gezählt und mit der nächsten
// Meldung nachgereicht.
internal sealed class CanaryDebouncer
{
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(1);
    private readonly object _gate = new();
    private DateTime? _last;
    private int _pending;

    // Treffer jetzt. Rückgabe: Zahl der Treffer, die JETZT zu melden sind (0 = zurückgehalten).
    public int Hit(DateTime nowUtc)
    {
        lock (_gate)
        {
            if (_last is { } last && nowUtc - last < Window)
            {
                _pending++;
                return 0;
            }
            var n = _pending + 1;
            _pending = 0;
            _last = nowUtc;
            return n;
        }
    }

    // Vom Minutentakt: zurückgehaltene Treffer, deren Minute vorbei ist.
    public int TakeDue(DateTime nowUtc)
    {
        lock (_gate)
        {
            if (_pending == 0 || _last is not { } last || nowUtc - last < Window) return 0;
            var n = _pending;
            _pending = 0;
            _last = nowUtc;
            return n;
        }
    }

    public int Pending { get { lock (_gate) return _pending; } }
}

// Meldung an den Server über den vorhandenen Hilfe-Weg (POST /api/agent/v1/help). Ein Server ohne
// Köder-Unterstützung liest nur user und text und legt einen Hilfe-Alarm an; ein neuerer erkennt
// kind "canary" und den Block canary (Vorfall-Alarm, H4).
internal static class CanaryReport
{
    public sealed record Hit(CanaryEvent Event, string Path, string NewPath, DateTime AtUtc, string Process, int? Pid, string User);

    public static string Body(Hit hit, int hits, string action, string isolation, int delaySeconds, string detail = "")
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            w.WriteString("user", "Köderdatei (Ransomware-Verdacht)");
            w.WriteString("text", Text(hit, hits, action, isolation, delaySeconds, detail));
            w.WriteString("kind", "canary");
            w.WriteStartObject("canary");
            w.WriteString("event", CanaryCheck.Code(hit.Event));
            w.WriteString("path", Cut(hit.Path, 300));
            if (hit.NewPath.Length > 0) w.WriteString("newPath", Cut(hit.NewPath, 300));
            w.WriteString("at", hit.AtUtc.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture));
            if (hit.Process.Length > 0) w.WriteString("process", Cut(hit.Process, 120));
            if (hit.Pid is { } pid) w.WriteNumber("pid", pid);
            w.WriteString("loggedOnUser", Cut(hit.User, 100));
            w.WriteNumber("hits", hits);
            w.WriteString("action", action);
            w.WriteString("isolation", isolation);
            if (isolation == "pending") w.WriteNumber("isolateInSeconds", delaySeconds);
            if (detail.Length > 0) w.WriteString("detail", Cut(detail, 300));
            w.WriteEndObject();
            w.WriteEndObject();
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    // Für ältere Server steht alles Wesentliche im Text (dort höchstens 500 Zeichen).
    public static string Text(Hit hit, int hits, string action, string isolation, int delaySeconds, string detail = "")
    {
        var head = isolation switch
        {
            "isolated" => "GERÄT ISOLIERT DURCH KÖDER",
            "failed" => "KÖDERDATEI AUSGELÖST — ISOLIERUNG GESCHEITERT",
            _ => "KÖDERDATEI AUSGELÖST (Ransomware-Verdacht)",
        };
        var proc = hit.Process.Length > 0 ? $"{hit.Process}{(hit.Pid is { } p ? $" (PID {p})" : "")}" : "unbekannt";
        var what = hit.NewPath.Length > 0 ? $"{CanaryCheck.Word(hit.Event)} → {hit.NewPath}" : CanaryCheck.Word(hit.Event);
        var act = action != "isolate" ? "nur Meldung"
            : isolation switch
            {
                "waiting" => "Isolierung, sobald ein zweiter Köder geändert wird",
                "pending" => delaySeconds > 0 ? $"Isolierung in {delaySeconds} s" : "Isolierung läuft",
                "isolated" => "isoliert (nur noch der RMM-Server erreichbar)",
                "failed" => "Isolierung gescheitert",
                "skipped" => "Isolierung übersprungen",
                "aborted" => "Isolierung abgebrochen (Richtlinie geändert)",
                _ => "Isolierung angefordert",
            };
        // hits 0 = Zustandsmeldung zur Isolierung, kein neuer Treffer.
        var text = $"{head}: {hit.Path} {what} um {hit.AtUtc.ToLocalTime():HH:mm:ss}; Prozess: {proc}; Benutzer: {(hit.User.Length > 0 ? hit.User : "niemand angemeldet")}; " +
                   $"{(hits > 0 ? $"Treffer: {hits}; " : "")}Aktion: {act}{(detail.Length > 0 ? $"; {detail}" : "")}";
        return Cut(text, 500);
    }

    private static string Cut(string s, int max) => s.Length <= max ? s : s[..(max - 1)] + "…";
}
