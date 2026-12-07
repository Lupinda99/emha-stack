using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;

namespace Emha.Collector.Core;

// Aufgabenplanung (Agent 2.9, Paket B / Abgleich Nr. 33), plattformneutral:
//   Build  die Aufgaben-XML für „schtasks /Create /XML" (TASK_CREATE). XML statt Schalter, weil
//          schtasks die Schalter je nach Sprache und Version unterschiedlich auslegt und die XML
//          Befehl und Argumente getrennt führt — ein Argument kann so nie zum Befehl werden.
//   Parse  die Liste aus Get-ScheduledTask/Get-ScheduledTaskInfo (JSON, sprachunabhängig) in das,
//          was die Oberfläche zeigt: Pfad, Status, letzter/nächster Lauf, Ergebnis, Konto, Auslöser
//          als deutscher Text.
internal static class TaskXml
{
    public sealed record CreateSpec(string Trigger, string Time, string Date, string Day, string Command, string Args, string RunAs, bool Highest);

    private static readonly XNamespace Ns = "http://schemas.microsoft.com/windows/2004/02/mit/task";
    private static readonly string[] Days = { "MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN" };
    private static readonly string[] DayElements = { "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday" };

    // Liefert (xml, "") oder (null, Grund). today: lokales Datum des Geräts (Beginn täglicher/wöchentlicher Läufe).
    public static (string? Xml, string Error) Build(CreateSpec s, DateTime today, string author)
    {
        if (s.RunAs is not ("system" or "user")) return (null, "runAs muss system oder user sein");
        if (s.RunAs == "user" && s.Trigger == "startup") return (null, "Beim Systemstart ist niemand angemeldet");
        if (s.Args.Length > 2000 || s.Args.Any(c => c < 0x20)) return (null, "Argumente zu lang oder mit Steuerzeichen");
        TimeSpan time = default;
        if (s.Trigger is "daily" or "weekly" or "once")
        {
            if (!TimeSpan.TryParseExact(s.Time, @"hh\:mm", CultureInfo.InvariantCulture, out time)) return (null, "Uhrzeit fehlt oder ist ungültig (HH:MM)");
        }
        XElement trigger;
        switch (s.Trigger)
        {
            case "daily":
                trigger = new XElement(Ns + "CalendarTrigger", Start(today.Date + time), Enabled(),
                    new XElement(Ns + "ScheduleByDay", new XElement(Ns + "DaysInterval", 1)));
                break;
            case "weekly":
            {
                var i = Array.IndexOf(Days, s.Day);
                if (i < 0) return (null, "Wochentag fehlt oder ist ungültig");
                trigger = new XElement(Ns + "CalendarTrigger", Start(today.Date + time), Enabled(),
                    new XElement(Ns + "ScheduleByWeek", new XElement(Ns + "WeeksInterval", 1),
                        new XElement(Ns + "DaysOfWeek", new XElement(Ns + DayElements[i]))));
                break;
            }
            case "once":
                if (!DateTime.TryParseExact(s.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date))
                    return (null, "Datum fehlt oder ist ungültig (JJJJ-MM-TT)");
                trigger = new XElement(Ns + "TimeTrigger", Start(date.Date + time), Enabled());
                break;
            case "logon":
                trigger = new XElement(Ns + "LogonTrigger", Enabled());
                break;
            case "startup":
                trigger = new XElement(Ns + "BootTrigger", Enabled());
                break;
            default:
                return (null, "Unbekannter Auslöser");
        }
        // SYSTEM: S-1-5-18, immer mit höchsten Rechten. Benutzer: die Gruppe „Benutzer" (S-1-5-32-545)
        // — läuft im Kontext dessen, der gerade angemeldet ist, ohne dass ein Kennwort gespeichert wird.
        var principal = s.RunAs == "system"
            ? new XElement(Ns + "Principal", new XAttribute("id", "Author"), new XElement(Ns + "UserId", "S-1-5-18"), new XElement(Ns + "RunLevel", "HighestAvailable"))
            : new XElement(Ns + "Principal", new XAttribute("id", "Author"), new XElement(Ns + "GroupId", "S-1-5-32-545"),
                new XElement(Ns + "RunLevel", s.Highest ? "HighestAvailable" : "LeastPrivilege"));
        var exec = new XElement(Ns + "Exec", new XElement(Ns + "Command", s.Command));
        if (s.Args.Length > 0) exec.Add(new XElement(Ns + "Arguments", s.Args));
        var task = new XElement(Ns + "Task", new XAttribute("version", "1.2"),
            new XElement(Ns + "RegistrationInfo",
                new XElement(Ns + "Author", author),
                new XElement(Ns + "Description", "Angelegt über die Fernwartung")),
            new XElement(Ns + "Triggers", trigger),
            new XElement(Ns + "Principals", principal),
            new XElement(Ns + "Settings",
                new XElement(Ns + "MultipleInstancesPolicy", "IgnoreNew"),
                new XElement(Ns + "DisallowStartIfOnBatteries", false),
                new XElement(Ns + "StopIfGoingOnBatteries", false),
                new XElement(Ns + "StartWhenAvailable", true),
                new XElement(Ns + "ExecutionTimeLimit", "PT72H"),
                new XElement(Ns + "Enabled", true)),
            new XElement(Ns + "Actions", new XAttribute("Context", "Author"), exec));
        // schtasks /XML erwartet UTF-16 — die Deklaration sagt es, die Datei schreibt der Aufrufer so.
        return ("<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n" + task.ToString(), "");

        XElement Start(DateTime at) => new(Ns + "StartBoundary", at.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture));
        XElement Enabled() => new(Ns + "Enabled", true);
    }

    // --- Liste -----------------------------------------------------------------------------------

    public sealed record TaskInfo(string Path, string Folder, string Name, string State, string RunAs, bool Highest,
        string Trigger, string Action, string? LastRun, string? NextRun, long? LastResult, string ResultText, string Author, bool Protected);

    // Ergebnis-Codes, die keine Fehler sind (SCHED_S_*).
    public static string ResultText(long? code) => code switch
    {
        null => "–",
        0 => "erfolgreich",
        0x41300 => "bereit",
        0x41301 => "läuft gerade",
        0x41302 => "ausgeschaltet",
        0x41303 => "noch nie gelaufen",
        0x41306 => "vom Benutzer beendet",
        0x8004131F => "läuft bereits (neue Instanz verworfen)",
        _ => $"Fehler 0x{code.Value & 0xFFFFFFFF:X}",
    };

    public static List<TaskInfo> Parse(JsonElement list)
    {
        var result = new List<TaskInfo>();
        if (list.ValueKind != JsonValueKind.Array) return result;
        foreach (var t in list.EnumerateArray())
        {
            if (t.ValueKind != JsonValueKind.Object) continue;
            var folder = Str(t, "path");
            var name = Str(t, "name");
            if (name.Length == 0) continue;
            if (folder.Length == 0) folder = "\\";
            var full = (folder.EndsWith('\\') ? folder : folder + "\\") + name;
            var user = Str(t, "user");
            var group = Str(t, "group");
            var runAs = user.Length > 0 ? AccountName(user) : group.Length > 0 ? $"Gruppe {AccountName(group)}" : "–";
            long? result1 = t.TryGetProperty("lastResult", out var lr) && lr.ValueKind == JsonValueKind.Number && lr.TryGetInt64(out var l) ? l : null;
            result.Add(new TaskInfo(full, folder, name, StateText(Str(t, "state")), runAs,
                Str(t, "runLevel").Equals("Highest", StringComparison.OrdinalIgnoreCase),
                TriggerText(t.TryGetProperty("triggers", out var tr) ? tr : default),
                ActionText(t.TryGetProperty("actions", out var ac) ? ac : default),
                Date(t, "lastRun"), Date(t, "nextRun"), result1, ResultText(result1), Str(t, "author"),
                ToolRules.IsAgentTask(full)));
        }
        return result.OrderBy(x => x.Path, StringComparer.OrdinalIgnoreCase).ToList();
    }

    // Review Paket B Nr. 13: Programme der Aufgaben, die als SYSTEM laufen (Pfad der Aufgabe → absolute .exe,
    // Umgebungsvariablen aufgelöst über expand). TaskTools.List prüft für diese, ob inzwischen jemand außer
    // Administratoren sie ändern kann. Höchstens max Einträge.
    public static Dictionary<string, string> SystemExecutables(JsonElement list, Func<string, string> expand, int max = 200)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (list.ValueKind != JsonValueKind.Array) return map;
        foreach (var t in list.EnumerateArray())
        {
            if (map.Count >= max) break;
            if (t.ValueKind != JsonValueKind.Object) continue;
            var name = Str(t, "name");
            if (name.Length == 0) continue;
            if (AccountName(Str(t, "user")) != "SYSTEM") continue;
            var folder = Str(t, "path");
            if (folder.Length == 0) folder = "\\";
            var full = (folder.EndsWith('\\') ? folder : folder + "\\") + name;
            if (!t.TryGetProperty("actions", out var actions) || actions.ValueKind != JsonValueKind.Array) continue;
            foreach (var a in actions.EnumerateArray())
            {
                var exe = expand(Str(a, "execute").Trim().Trim('"'));
                if (exe.Length > 3 && char.IsLetter(exe[0]) && exe[1] == ':' && exe[2] == '\\'
                    && exe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && exe.IndexOfAny(new[] { '"', '*', '?', '<', '>', '|' }) < 0)
                {
                    map[full] = exe;
                    break;
                }
            }
        }
        return map;
    }

    // Get-ScheduledTask liefert die Zahl ODER den Namen des Zustands, je nachdem, wie ConvertTo-Json
    // die Aufzählung schreibt — beides abfangen (StateEnum: 0 Unknown, 1 Disabled, 2 Queued, 3 Ready, 4 Running).
    private static string StateText(string s) => s switch
    {
        "Ready" or "3" => "bereit",
        "Running" or "4" => "läuft",
        "Disabled" or "1" => "ausgeschaltet",
        "Queued" or "2" => "wartet",
        _ => "unbekannt",
    };

    private static string AccountName(string s) => s switch
    {
        "S-1-5-18" or "SYSTEM" or "NT AUTHORITY\\SYSTEM" => "SYSTEM",
        "S-1-5-19" => "LOKALER DIENST",
        "S-1-5-20" => "NETZWERKDIENST",
        "S-1-5-32-545" => "Benutzer",
        "S-1-5-32-544" => "Administratoren",
        _ => s,
    };

    private static string ActionText(JsonElement actions)
    {
        if (actions.ValueKind != JsonValueKind.Array) return "";
        var parts = new List<string>();
        foreach (var a in actions.EnumerateArray())
        {
            var exe = Str(a, "execute");
            var args = Str(a, "arguments");
            if (exe.Length > 0) parts.Add(args.Length > 0 ? $"{exe} {args}" : exe);
            else if (Str(a, "classId").Length > 0) parts.Add($"COM-Handler {Str(a, "classId")}");
        }
        var text = string.Join(" · ", parts);
        return text.Length > 600 ? text[..600] + "…" : text;
    }

    // CimClassName der Auslöser → deutscher Text.
    public static string TriggerText(JsonElement triggers)
    {
        if (triggers.ValueKind != JsonValueKind.Array) return "kein Auslöser";
        var parts = new List<string>();
        foreach (var t in triggers.EnumerateArray())
        {
            var kind = Str(t, "kind");
            var at = Str(t, "start");
            var clock = DateTime.TryParse(at, CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) ? d.ToString("HH:mm", CultureInfo.InvariantCulture) : "";
            var text = kind switch
            {
                "MSFT_TaskDailyTrigger" => Every(t, "daysInterval", "täglich", "Tage") + (clock.Length > 0 ? $" um {clock}" : ""),
                "MSFT_TaskWeeklyTrigger" => $"wöchentlich{WeekDays(t)}" + (clock.Length > 0 ? $" um {clock}" : ""),
                "MSFT_TaskTimeTrigger" => d != default ? $"einmalig am {d.ToString("dd.MM.yyyy HH:mm", CultureInfo.InvariantCulture)}" : "einmalig",
                "MSFT_TaskLogonTrigger" => "bei Anmeldung" + (Str(t, "userId").Length > 0 ? $" von {Str(t, "userId")}" : ""),
                "MSFT_TaskBootTrigger" => "beim Systemstart",
                "MSFT_TaskIdleTrigger" => "im Leerlauf",
                "MSFT_TaskEventTrigger" => "bei Ereignis",
                "MSFT_TaskSessionStateChangeTrigger" => "bei Sitzungswechsel (Sperren/Verbinden)",
                "MSFT_TaskRegistrationTrigger" => "beim Anlegen",
                "" => "Auslöser",
                _ => kind.Replace("MSFT_Task", "").Replace("Trigger", ""),
            };
            if (Str(t, "repetition").Length > 0) text += $", wiederholt {Duration(Str(t, "repetition"))}";
            if (t.TryGetProperty("enabled", out var en) && en.ValueKind == JsonValueKind.False) text += " (aus)";
            parts.Add(text);
        }
        return parts.Count == 0 ? "kein Auslöser" : string.Join("; ", parts);
    }

    private static string Every(JsonElement t, string field, string one, string many) =>
        t.TryGetProperty(field, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var n) && n > 1 ? $"alle {n} {many}" : one;

    // DaysOfWeek als Bitmaske (1 = Sonntag … 64 = Samstag).
    private static string WeekDays(JsonElement t)
    {
        if (!t.TryGetProperty("daysOfWeek", out var v) || v.ValueKind != JsonValueKind.Number || !v.TryGetInt32(out var mask) || mask == 0) return "";
        var names = new[] { "So", "Mo", "Di", "Mi", "Do", "Fr", "Sa" };
        var order = new[] { 1, 2, 3, 4, 5, 6, 0 };
        return " (" + string.Join(", ", order.Where(i => (mask & (1 << i)) != 0).Select(i => names[i])) + ")";
    }

    // ISO-8601-Dauer (PT15M, PT1H, P1D) → „alle 15 min".
    public static string Duration(string iso)
    {
        try
        {
            var ts = System.Xml.XmlConvert.ToTimeSpan(iso);
            if (ts.TotalDays >= 1 && ts.TotalDays == Math.Floor(ts.TotalDays)) return $"alle {ts.TotalDays:0} Tag(e)";
            if (ts.TotalHours >= 1 && ts.TotalHours == Math.Floor(ts.TotalHours)) return $"alle {ts.TotalHours:0} h";
            return $"alle {ts.TotalMinutes:0} min";
        }
        catch
        {
            return iso;
        }
    }

    // Get-ScheduledTaskInfo meldet „nie" als 30.11.1999 — das ist kein Datum.
    private static string? Date(JsonElement t, string name)
    {
        var s = Str(t, name);
        if (s.Length == 0) return null;
        if (!DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var d)) return null;
        return d.Year < 2000 ? null : d.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
    }

    private static string Str(JsonElement o, string name) =>
        o.ValueKind == JsonValueKind.Object && o.TryGetProperty(name, out var v)
            ? v.ValueKind switch { JsonValueKind.String => v.GetString() ?? "", JsonValueKind.Number => v.GetRawText(), _ => "" }
            : "";
}
