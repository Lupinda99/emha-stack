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

    // Welche Sitzung ist „der angemeldete Benutzer"? Die Konsolensitzung, wenn dort jemand aktiv ist,
    // sonst die einzige aktive. Mehrere aktive ohne Konsole (Terminalserver): keine — sonst landete Ausgabe
    // oder ein sichtbares Programm bei einem beliebigen Menschen (Review Nr. 6).
    // Liefert den Index in activeIds, -1 = niemand angemeldet, -2 = nicht eindeutig.
    public static int PickSession(IReadOnlyList<int> activeIds, int consoleId)
    {
        if (activeIds.Count == 0) return -1;
        for (var i = 0; i < activeIds.Count; i++) if (activeIds[i] == consoleId) return i;
        return activeIds.Count == 1 ? 0 : -2;
    }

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

    // --- Wer darf ein Programm ändern? (Review Paket B, Nr. 2) --------------------------------------

    // Positivliste: schreiben (inkl. Rechte ändern, Besitz übernehmen, löschen) dürfen an Programm und
    // Ordnern darüber nur SYSTEM, Administratoren und TrustedInstaller; der Besitzer muss einer davon
    // sein (ein Besitzer darf die Rechte immer ändern). CREATOR OWNER zählt nur als „nur vererbt" — und
    // solche Einträge gelten für das Objekt selbst ohnehin nicht.
    public static readonly string[] TrustedWriterSids =
    {
        "S-1-5-18", "S-1-5-32-544", "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
    };

    // Rechte-Bits (ACCESS_MASK): WriteData/AddFile 0x2, AppendData/AddSubdirectory 0x4, WriteEA 0x10,
    // DeleteChild 0x40, WriteAttributes 0x100, DELETE 0x10000, WRITE_DAC 0x40000, WRITE_OWNER 0x80000,
    // GENERIC_ALL 0x10000000, GENERIC_WRITE 0x40000000.
    public const long WriteMask = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;

    public readonly record struct Ace(string Sid, long Rights, bool Allow, bool InheritOnly);

    // Liefert "" oder die SID, die schreiben dürfte (bzw. "Besitzer <SID>").
    public static string UntrustedWriter(IEnumerable<Ace> aces, string? ownerSid)
    {
        if (string.IsNullOrEmpty(ownerSid) || !TrustedWriterSids.Contains(ownerSid, StringComparer.OrdinalIgnoreCase))
            return $"Besitzer {ownerSid ?? "unbekannt"}";
        foreach (var a in aces)
        {
            if (!a.Allow || a.InheritOnly) continue;
            if ((a.Rights & WriteMask) == 0) continue;
            if (!TrustedWriterSids.Contains(a.Sid, StringComparer.OrdinalIgnoreCase)) return a.Sid;
        }
        return "";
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
    // löschen — darüber liefe sonst Inventar/Deinstallation zu fremden Zeiten. Geschützt ist der ganze
    // Ordner \EMHA\ außer \EMHA\Aufgaben\ (dort legt TASK_CREATE an) und alles, was mit \EmhaAgent
    // beginnt. Erwartet einen Pfad, der TaskPathError bestanden hat (keine „."/„.."-Bestandteile).
    public static bool IsAgentTask(string path)
    {
        var p = (path ?? "").Trim();
        if (p.StartsWith(@"\EmhaAgent", StringComparison.OrdinalIgnoreCase)) return true;
        if (!p.StartsWith(@"\EMHA\", StringComparison.OrdinalIgnoreCase)) return false;
        return !p.StartsWith(CreateRoot + @"\", StringComparison.OrdinalIgnoreCase);
    }

    // Form eines Aufgabenpfads: \Ordner\…\Name, keine leeren, „."/„.."-Bestandteile und keine mit Punkt
    // oder Leerzeichen am Ende — sonst ließe sich ein Textpräfix wie \EMHA\Aufgaben\..\Collector an der
    // Schutzprüfung vorbeischieben, falls die Aufgabenplanung relative Bestandteile auflöst.
    public static string TaskPathError(string path)
    {
        var p = path ?? "";
        if (p.Length < 2 || p.Length > 400 || p[0] != '\\') return "Ungültiger Aufgabenpfad";
        if (p.Any(c => c < 0x20 || "*?\"<>|:/".Contains(c))) return "Aufgabenpfad enthält unzulässige Zeichen";
        if (p[1..].Split('\\').Any(s => s.Length == 0 || s.Trim() != s || s.EndsWith('.')))
            return "Aufgabenpfad enthält leere oder relative Bestandteile";
        return "";
    }

    // Ordner unter \Microsoft\Windows\, deren Aufgaben Schutz liefern (Virenschutz, Updates, Sicherung):
    // weder aus- noch löschen. Ausführen bleibt erlaubt (z. B. Defender-Scan anstoßen).
    private static readonly string[] ProtectedWindowsFolders =
    {
        @"\Microsoft\Windows\Windows Defender\", @"\Microsoft\Windows\WindowsUpdate\", @"\Microsoft\Windows\UpdateOrchestrator\",
        @"\Microsoft\Windows\WaaSMedic\", @"\Microsoft\Windows\Backup\", @"\Microsoft\Windows\FileHistory\",
        @"\Microsoft\Windows\SystemRestore\", @"\Microsoft\Windows\ExploitGuard\",
    };

    // Was mit einer bestehenden Aufgabe geschehen darf. action: run | enable | disable | delete. "" = erlaubt.
    // TASK_ENABLE/TASK_DELETE/TASK_RUN sind zusätzlich signaturpflichtig (SignaturePolicy.Always).
    public static string TaskChangeAllowed(string path, string action)
    {
        var p = path ?? "";
        var bad = TaskPathError(p);
        if (bad.Length > 0) return bad;
        if (IsAgentTask(p)) return "Aufgaben des Agenten selbst lassen sich hier nicht ändern";
        if (action is "disable" or "delete" && ProtectedWindowsFolders.Any(f => p.StartsWith(f, StringComparison.OrdinalIgnoreCase)))
            return "Schutz-Aufgaben von Windows (Virenschutz, Updates, Sicherung) werden nicht aus- oder abgeschaltet";
        // Windows-eigene Aufgaben: ausführen und ein-/ausschalten ja (z. B. Telemetrie abschalten),
        // löschen nie — ein Update legt sie ohnehin wieder an, und manche fehlen danach wirklich.
        if (action == "delete" && p.StartsWith(@"\Microsoft\", StringComparison.OrdinalIgnoreCase))
            return "Aufgaben von Windows (\\Microsoft\\…) werden nicht gelöscht — höchstens ausgeschaltet";
        return "";
    }

    // PowerShell für die Deinstallation (ScheduledTasks.Remove): alle Aufgaben und Unterordner unter
    // CreateRoot löschen, dann den Ordner selbst (über die COM-Schnittstelle der Aufgabenplanung; schtasks
    // kann keine Ordner). Fehlt der Ordner, passiert nichts.
    public static string RemoveCreatedTasksScript()
    {
        var parent = CreateRoot[..CreateRoot.LastIndexOf('\\')];
        var leaf = CreateRoot[(CreateRoot.LastIndexOf('\\') + 1)..];
        return "$s = New-Object -ComObject Schedule.Service; $s.Connect(); " +
               "function Clear-TaskFolder($f) { foreach ($sub in @($f.GetFolders(0))) { Clear-TaskFolder $sub; $f.DeleteFolder($sub.Name, 0) }; " +
               "foreach ($t in @($f.GetTasks(1))) { $f.DeleteTask($t.Name, 0) } }; " +
               $"try {{ $a = $s.GetFolder('{CreateRoot}'); Clear-TaskFolder $a; $s.GetFolder('{parent}').DeleteFolder('{leaf}', 0) }} catch {{ }}; 1";
    }

    // Vollständiger Pfad einer neuen Aufgabe aus Ordner und Name (beide schon vom Server geprüft;
    // hier noch einmal, der Agent vertraut dem Server nicht). Wie TASK_NAME_RE: kein Punkt oder
    // Leerzeichen am Anfang/Ende.
    public static string? TaskCreatePath(string name, string folder)
    {
        static bool Ok(string s) => s.Length is > 0 and <= 100 && s.Trim() == s && !s.EndsWith('.') && char.IsLetterOrDigit(s[0])
            && s.All(c => char.IsLetterOrDigit(c) || c is ' ' or '.' or '_' or '-');
        if (!Ok(name ?? "")) return null;
        if (!string.IsNullOrEmpty(folder) && !Ok(folder)) return null;
        return string.IsNullOrEmpty(folder) ? $@"{CreateRoot}\{name}" : $@"{CreateRoot}\{folder}\{name}";
    }

    // --- Registry-Suche ------------------------------------------------------------------------

    public enum RegAccess { Allowed, Blocked, Ancestor }

    private static readonly string[] LsaSecretKeys = { "JD", "Skew1", "GBG", "Data" };
    private static readonly string[] SystemUserHives = { ".DEFAULT", "S-1-5-18", "S-1-5-19", "S-1-5-20" };

    // Sperrliste für Suchen und Exportieren (Review Paket B, Nr. 1): die Kontendatenbank (HKLM\SAM),
    // LSA-Geheimnisse (HKLM\SECURITY, Lsa\JD/Skew1/GBG/Data = Boot-Key-Teile), die Schlüssel des Agenten
    // (HKLM\SOFTWARE\EMHA) und die Hives angemeldeter Benutzer unter HKU (gespeicherte Kennwörter von
    // PuTTY, WinSCP …) — erlaubt sind dort nur .DEFAULT und die Dienstkonten. Blocked: der Schlüssel liegt
    // in einem gesperrten Bereich. Ancestor: er enthält einen (Export ganz ablehnen, Suche überspringt).
    // Dieselbe Regel steht in doku/rmm/command-state.js (registryAccess) — Testfälle gleich halten.
    public static RegAccess RegistryAccess(string hive, string path)
    {
        var s = (path ?? "").Split('\\', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        bool Is(int i, string v) => s.Length > i && string.Equals(s[i], v, StringComparison.OrdinalIgnoreCase);
        switch ((hive ?? "").ToUpperInvariant())
        {
            case "HKLM":
                if (s.Length == 0) return RegAccess.Ancestor;
                if (Is(0, "SAM") || Is(0, "SECURITY")) return RegAccess.Blocked;
                if (Is(0, "SOFTWARE") && Is(1, "EMHA")) return RegAccess.Blocked;
                if (Is(0, "SOFTWARE") && s.Length == 1) return RegAccess.Ancestor;
                if (!Is(0, "SYSTEM")) return RegAccess.Allowed;
                if (s.Length == 1) return RegAccess.Ancestor;
                var cs = s[1];
                var controlSet = cs.Equals("CurrentControlSet", StringComparison.OrdinalIgnoreCase)
                    || (cs.Length == 13 && cs.StartsWith("ControlSet", StringComparison.OrdinalIgnoreCase) && cs[10..].All(char.IsAsciiDigit));
                if (!controlSet) return RegAccess.Allowed;
                if (s.Length == 2) return RegAccess.Ancestor;
                if (!Is(2, "Control")) return RegAccess.Allowed;
                if (s.Length == 3) return RegAccess.Ancestor;
                if (!Is(3, "Lsa")) return RegAccess.Allowed;
                if (s.Length == 4) return RegAccess.Ancestor;
                return LsaSecretKeys.Any(k => Is(4, k)) ? RegAccess.Blocked : RegAccess.Allowed;
            case "HKU":
                if (s.Length == 0) return RegAccess.Ancestor;
                return SystemUserHives.Any(h => Is(0, h)) ? RegAccess.Allowed : RegAccess.Blocked;
            default:
                return RegAccess.Allowed;
        }
    }

    // Groß-/Kleinschreibung egal, reiner Text — kein Muster, das auf dem Gerät Zeit fressen könnte.
    public static bool RegistryMatch(string? text, string pattern) =>
        !string.IsNullOrEmpty(text) && pattern.Length > 0 && text.Contains(pattern, StringComparison.OrdinalIgnoreCase);
}
