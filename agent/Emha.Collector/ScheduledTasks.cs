using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;

namespace Emha.Collector;

// Die beiden geplanten Aufgaben, über die der Collector regelmäßig läuft.
//
// Warum keine COM-Automatisierung der Aufgabenplanung: schtasks.exe ist auf jedem Windows seit
// XP vorhanden, braucht keine zusätzliche Abhängigkeit im Paket und ist bei einem Fehlschlag
// lesbar — die Fehlermeldung kann man im Protokoll nachlesen und von Hand nachvollziehen.
//
// Warum zwei Aufgaben und nicht eine: die beiden Läufe beantworten verschiedene Fragen und haben
// deshalb verschiedene Takte. Messwerte sind klein und sollen aktuell sein; ein Vollinventar ist
// groß und ändert sich selten. Beides in einen Fünf-Minuten-Takt zu werfen hieße, bei 3000
// Geräten täglich ein Vielfaches an Daten zu bewegen, das sich nie geändert hat.
[SupportedOSPlatform("windows")]
internal static class ScheduledTasks
{
    public const string MetricsTask = @"\EMHA\Collector Messwerte";
    public const string InventoryTask = @"\EMHA\Collector Inventar";
    public const string TrayTask = @"\EMHA\Collector Symbol";

    public static bool Install(int metricsMinutes, out string error)
    {
        var exe = Environment.ProcessPath ?? "";
        if (exe.Length == 0)
        {
            error = "Eigener Programmpfad nicht ermittelbar";
            return false;
        }

        // /RU SYSTEM: der Lauf braucht Rechte, die ein angemeldeter Benutzer nicht hat (WMI-
        // Sicherheitsanbieter, AD-Abfragen auf einem DC), und er soll auch laufen, wenn niemand
        // angemeldet ist. /RL HIGHEST, damit die Aufgabe nicht in der gefilterten Token-Variante
        // startet.
        var ok1 = Run(
            $"/Create /F /TN \"{MetricsTask}\" /TR \"\\\"{exe}\\\" --metrics\" " +
            $"/SC MINUTE /MO {metricsMinutes} /RU SYSTEM /RL HIGHEST", out var e1);

        // Vollinventar nachts. Die Minutenangabe ist bewusst krumm: laufen dreitausend Geräte
        // exakt um 03:00:00 los, trifft das den Server als eine einzige Welle (Kap. 102). Der
        // Versatz aus dem Rechnernamen verteilt sie über eine Stunde, ohne dass der Server dafür
        // etwas verteilen müsste.
        var minute = Math.Abs(Environment.MachineName.GetHashCode()) % 60;
        var ok2 = Run(
            $"/Create /F /TN \"{InventoryTask}\" /TR \"\\\"{exe}\\\" --upload\" " +
            $"/SC DAILY /ST 03:{minute:00} /RU SYSTEM /RL HIGHEST", out var e2);

        // Das Tray-Symbol bei jeder Anmeldung, in der Sitzung des angemeldeten Benutzers.
        // /RU "BUILTIN\Benutzer" gibt es nicht sprachunabhaengig — deshalb ueber die bekannte
        // SID S-1-5-32-545 (Benutzer), aufgeloest in den Namen dieser Sprachfassung
        // (UsersGroupName). Die Form "*S-1-5-32-545" versteht schtasks nicht: bis 2.7.0 scheiterte
        // die Aufgabe mit "Zuordnungen von Kontennamen ... nicht durchgefuehrt", das Symbol fehlte.
        //
        // Bewusst KEIN Eintrag unter HKLM\...\Run: dort startet das Programm mit sichtbarem
        // Konsolenfenster, weil es ein Konsolenprogramm ist. Die Aufgabenplanung startet es ohne.
        var ok3 = Run(
            $"/Create /F /TN \"{TrayTask}\" /TR \"\\\"{exe}\\\" --tray\" " +
            $"/SC ONLOGON /RU \"{UsersGroupName()}\" /RL LIMITED", out var e3);

        error = string.Join(" | ", new[] { e1, e2, e3 }.Where(x => x.Length > 0));
        // Das Symbol ist Beiwerk: schlaegt nur diese Aufgabe fehl, gilt die Einrichtung trotzdem
        // als gelungen. Messwerte und Inventar sind das, worauf es ankommt.
        if (!ok3 && e3.Length > 0) error = "Symbol-Aufgabe: " + e3;
        return ok1 && ok2;
    }

    // Nur Messwerte und Inventar — übernimmt der Dienst. Das Symbol bleibt eine Aufgabe, weil
    // es in der Sitzung des angemeldeten Benutzers laufen muss, nicht als SYSTEM.
    public static void RemoveDataTasks()
    {
        Run($"/Delete /F /TN \"{MetricsTask}\"", out _);
        Run($"/Delete /F /TN \"{InventoryTask}\"", out _);
    }

    private static string UsersGroupName()
    {
        try
        {
            return new System.Security.Principal.SecurityIdentifier("S-1-5-32-545")
                .Translate(typeof(System.Security.Principal.NTAccount)).Value;
        }
        catch
        {
            return @"BUILTIN\Users";
        }
    }

    public static bool InstallTrayOnly(out string error)
    {
        var exe = Environment.ProcessPath ?? "";
        return Run(
            $"/Create /F /TN \"{TrayTask}\" /TR \"\\\"{exe}\\\" --tray\" " +
            $"/SC ONLOGON /RU \"{UsersGroupName()}\" /RL LIMITED", out error);
    }

    public static void Remove()
    {
        Run($"/Delete /F /TN \"{MetricsTask}\"", out _);
        Run($"/Delete /F /TN \"{InventoryTask}\"", out _);
        Run($"/Delete /F /TN \"{TrayTask}\"", out _);
        // Seit 2.9: auch die per TASK_CREATE angelegten Aufgaben (\EMHA\Aufgaben\…) — sie liefen sonst als
        // SYSTEM weiter, ohne dass jemand sie noch verwaltet, und der Ordner \EMHA bliebe stehen.
        PowerShellRunner.Run(Core.ToolRules.RemoveCreatedTasksScript());
        RemoveFolder();
    }

    // schtasks.exe kann Aufgaben loeschen, aber keine Ordner. Ohne diesen Schritt bleibt in der
    // Aufgabenplanung ein leerer Ordner "EMHA" stehen — sichtbarer Rest einer Software, die es
    // auf dem Rechner nicht mehr gibt. Die Aufgabenplanung selbst kann es ueber ihre
    // COM-Schnittstelle, und die ist aus PowerShell in vier Zeilen erreichbar.
    //
    // Fehlschlag ist hier kein Fehler: gibt es den Ordner nicht (oder nicht mehr), ist das genau
    // das gewuenschte Ergebnis.
    private static void RemoveFolder()
    {
        PowerShellRunner.Run(
            "$s = New-Object -ComObject Schedule.Service; " +
            "$s.Connect(); " +
            "$s.GetFolder('\\').DeleteFolder('EMHA', 0); " +
            "1");
    }

    // Deinstallation per Befehl (2.7, SelfUninstall.cs): einmalige Aufgabe als SYSTEM, sofort
    // gestartet. Bewusst NICHT im Ordner \EMHA — der wird beim Aufräumen gelöscht, während diese
    // Aufgabe noch läuft. Die Startzeit in zwei Minuten ist nur die Rückfallebene, falls /Run
    // scheitert; /SD bleibt weg, weil das Datumsformat von der Sprache des Systems abhängt.
    public static bool CreateUninstallTask(string exe, string commandId, out string error)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(commandId, "^[A-Za-z0-9-]{1,64}$"))
        {
            error = "Ungültige Befehls-ID";
            return false;
        }
        var at = DateTime.Now.AddMinutes(2);
        if (!Run($"/Create /F /TN \"{SelfUninstall.TaskName}\" /TR \"\\\"{exe}\\\" --uninstall-run {commandId}\" " +
                 $"/SC ONCE /ST {at:HH:mm} /RU SYSTEM /RL HIGHEST", out error))
            return false;
        Run($"/Run /TN \"{SelfUninstall.TaskName}\"", out var runError);
        if (runError.Length > 0) Config.Log($"Deinstallationsaufgabe nicht sofort gestartet ({runError}) — sie startet um {at:HH:mm}");
        error = "";
        return true;
    }

    public static void RemoveUninstallTask() => Run($"/Delete /F /TN \"{SelfUninstall.TaskName}\"", out _);

    public static bool Exists(string taskName)
    {
        return Run($"/Query /TN \"{taskName}\"", out _);
    }

    private static bool Run(string arguments, out string error)
    {
        error = "";
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "schtasks.exe",
                Arguments = arguments,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            using var proc = Process.Start(psi);
            if (proc is null)
            {
                error = "schtasks.exe konnte nicht gestartet werden";
                return false;
            }
            var stdout = proc.StandardOutput.ReadToEnd();
            var stderr = proc.StandardError.ReadToEnd();
            proc.WaitForExit(30000);
            if (proc.ExitCode != 0)
            {
                error = (stderr.Trim().Length > 0 ? stderr : stdout).Trim();
                return false;
            }
            return true;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return false;
        }
    }
}
