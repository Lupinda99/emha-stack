using System.Text;

namespace Emha.Collector.Core;

// Regeln der Werkzeuge aus Agent 2.9 (Paket B), plattformneutral und ohne Seiteneffekte — damit sie
// im Linux-Testcontainer (build.sh, Schritt 0) geprüft werden können.
//
//   RunAs          Kontext eines Laufs: SYSTEM oder die aktive Benutzersitzung
//   ExeAllowed     PROCESS_START/TASK_CREATE: nur .exe unter Programme bzw. Windows
//   QuoteArgument  Befehlszeile für CreateProcessAsUser (dieselben Regeln wie .NET ArgumentList)
//   Task*          was an geplanten Aufgaben geändert werden darf
internal static class ToolRules
{
    public enum RunAs { System, User, Invalid }

    // Fehlt der Parameter → SYSTEM (wie bis 2.8). Ein unbekannter Wert ist ein Fehler, kein SYSTEM:
    // ein Tippfehler im Server darf nicht still mit den höchsten Rechten laufen.
    public static RunAs ParseRunAs(string? value) => (value ?? "") switch
    {
        "" or "system" => RunAs.System,
        "user" => RunAs.User,
        _ => RunAs.Invalid,
    };

    // Ein Programm darf nur aus den Ordnern starten, in die ohne Administratorrechte niemand schreibt
    // (Spec agent-29 B3). roots: die Ordner dieses Rechners (%ProgramFiles%, %ProgramFiles(x86)%,
    // %SystemRoot%), vom Aufrufer aus der Umgebung des Dienstes. Liefert "" oder den Grund.
    //
    // Bewusst als Text geprüft statt über Path.GetFullPath: die Prüfung muss auch im Linux-Test
    // dieselbe sein. Deshalb wird alles abgelehnt, was die Bedeutung eines Pfades verschieben kann:
    // „..", „.\", Gerätepfade (\\?\, \\.\), UNC, alternative Datenströme (zweiter Doppelpunkt),
    // Kurznamen (~1), Schrägstriche.
    public static string ExeAllowed(string path, IEnumerable<string> roots)
    {
        var p = (path ?? "").Trim();
        if (p.Length < 8 || p.Length > 1024) return "Pfad fehlt oder ist zu lang";
        if (p.Any(c => c < 0x20 || "/\"*?<>|".Contains(c))) return "Pfad enthält unzulässige Zeichen";
        if (!(char.IsAsciiLetter(p[0]) && p[1] == ':' && p[2] == '\\')) return "Nur ein absoluter Pfad mit Laufwerk (C:\\…)";
        if (p.IndexOf(':', 2) >= 0) return "Pfad enthält einen weiteren Doppelpunkt";
        if (p.Contains('~')) return "Kurznamen (~1) sind nicht erlaubt — den vollständigen Namen angeben";
        var parts = p[3..].Split('\\');
        if (parts.Any(s => s.Length == 0 || s == "." || s == ".." || s.EndsWith('.') || s.EndsWith(' ')))
            return "Pfad enthält leere oder relative Bestandteile";
        if (!p.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) return "Nur Programme (.exe)";
        foreach (var root in roots)
        {
            var r = (root ?? "").Trim().TrimEnd('\\');
            if (r.Length < 3) continue;
            if (p.StartsWith(r + "\\", StringComparison.OrdinalIgnoreCase)) return "";
        }
        return "Nur Programme unter „Programme“ oder im Windows-Ordner dürfen gestartet werden";
    }

    // Ein Argument für eine Windows-Befehlszeile (CommandLineToArgvW-Regeln, wie .NET es für
    // ProcessStartInfo.ArgumentList tut). Leere Argumente werden "" — sonst verschwänden sie.
    public static string QuoteArgument(string arg)
    {
        if (arg.Length > 0 && !arg.Any(c => c is ' ' or '\t' or '\n' or '\v' or '"')) return arg;
        var sb = new StringBuilder("\"");
        var backslashes = 0;
        foreach (var c in arg)
        {
            if (c == '\\') { backslashes++; continue; }
            if (c == '"') { sb.Append('\\', backslashes * 2 + 1); sb.Append('"'); backslashes = 0; continue; }
            sb.Append('\\', backslashes);
            backslashes = 0;
            sb.Append(c);
        }
        sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    public static string CommandLine(string exe, IEnumerable<string> args) =>
        string.Join(' ', new[] { QuoteArgument(exe) }.Concat(args.Select(QuoteArgument)));

    // --- Aufgabenplanung -----------------------------------------------------------------------

    // Wo der Agent Aufgaben anlegt (TASK_CREATE). Nicht direkt unter \EMHA\: dort liegen die eigenen
    // Aufgaben des Agenten (ScheduledTasks.cs), die nie überschrieben werden dürfen.
    public const string CreateRoot = @"\EMHA\Aufgaben";

    // Die eigenen Aufgaben des Agenten (ScheduledTasks.cs, SelfUninstall.cs): nie ausführen, ändern,
    // löschen — darüber liefe sonst Inventar/Deinstallation zu fremden Zeiten.
    public static bool IsAgentTask(string path)
    {
        var p = (path ?? "").Trim();
        return p.StartsWith(@"\EMHA\Collector", StringComparison.OrdinalIgnoreCase)
            || p.StartsWith(@"\EmhaAgent", StringComparison.OrdinalIgnoreCase);
    }

    // Was mit einer bestehenden Aufgabe geschehen darf. action: run | enable | delete. "" = erlaubt.
    public static string TaskChangeAllowed(string path, string action)
    {
        var p = (path ?? "").Trim();
        if (p.Length < 2 || p[0] != '\\' || p.EndsWith('\\') || p.Contains(@"\\")) return "Ungültiger Aufgabenpfad";
        if (p.Any(c => c < 0x20 || "*?\"<>|:/".Contains(c))) return "Aufgabenpfad enthält unzulässige Zeichen";
        if (IsAgentTask(p)) return "Aufgaben des Agenten selbst lassen sich hier nicht ändern";
        // Windows-eigene Aufgaben: ausführen und ein-/ausschalten ja (z. B. Telemetrie abschalten),
        // löschen nie — ein Update legt sie ohnehin wieder an, und manche fehlen danach wirklich.
        if (action == "delete" && p.StartsWith(@"\Microsoft\", StringComparison.OrdinalIgnoreCase))
            return "Aufgaben von Windows (\\Microsoft\\…) werden nicht gelöscht — höchstens ausgeschaltet";
        return "";
    }

    // Vollständiger Pfad einer neuen Aufgabe aus Ordner und Name (beide schon vom Server geprüft;
    // hier noch einmal, der Agent vertraut dem Server nicht).
    public static string? TaskCreatePath(string name, string folder)
    {
        static bool Ok(string s) => s.Length is > 0 and <= 100 && s.Trim() == s && s != "." && s != ".."
            && s.All(c => char.IsLetterOrDigit(c) || c is ' ' or '.' or '_' or '-');
        if (!Ok(name ?? "")) return null;
        if (!string.IsNullOrEmpty(folder) && !Ok(folder)) return null;
        return string.IsNullOrEmpty(folder) ? $@"{CreateRoot}\{name}" : $@"{CreateRoot}\{folder}\{name}";
    }

    // --- Registry-Suche ------------------------------------------------------------------------

    // Groß-/Kleinschreibung egal, reiner Text — kein Muster, das auf dem Gerät Zeit fressen könnte.
    public static bool RegistryMatch(string? text, string pattern) =>
        !string.IsNullOrEmpty(text) && pattern.Length > 0 && text.Contains(pattern, StringComparison.OrdinalIgnoreCase);
}
