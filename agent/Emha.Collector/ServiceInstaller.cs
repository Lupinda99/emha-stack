using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;

namespace Emha.Collector;

// Registriert den Dienst „EMHA Agent" — mit sc.exe, aus demselben Grund wie ScheduledTasks.cs
// mit schtasks.exe: auf jedem Windows vorhanden, keine Abhängigkeit im Paket, und bei einem
// Fehlschlag steht im Protokoll ein Satz, den man von Hand nachvollziehen kann.
[SupportedOSPlatform("windows")]
internal static class ServiceInstaller
{
    public const string Name = "EmhaAgent";
    private static readonly string DisplayName = $"{Brand.Name} Agent";

    public static bool Install(out string error)
    {
        var exe = Environment.ProcessPath ?? "";
        if (exe.Length == 0)
        {
            error = "Eigener Programmpfad nicht ermittelbar";
            return false;
        }

        // Ein Leerzeichen nach jedem "="-Argument — sc.exe besteht darauf.
        // 1073 = existiert schon: dann nur den Pfad nachziehen (Update auf neue Version).
        var created = Run($"create {Name} binPath= \"\\\"{exe}\\\" --service\" start= auto DisplayName= \"{DisplayName}\" obj= LocalSystem", out var e1);
        if (!created && !e1.Contains("1073"))
        {
            error = e1;
            return false;
        }
        if (!created)
        {
            Run($"config {Name} binPath= \"\\\"{exe}\\\" --service\" start= auto", out _);
            // Update: läuft noch der Prozess der alten Version (die MSI tauscht die Datei per
            // Umbenennen, der alte Prozess lebt weiter), würde "sc start" nur 1056 melden und die
            // neue Version liefe erst nach dem nächsten Neustart. Also erst anhalten.
            Run($"stop {Name}", out _);
            for (var i = 0; i < 20; i++)
            {
                if (!Run($"query {Name}", out var q) || q.Contains("STOPPED")) break;
                Thread.Sleep(1000);
            }
        }

        Run($"description {Name} \"Meldet Zustand und Inventar dieses Geräts an emha.app und führt freigegebene Befehle aus.\"", out _);
        // Nach einem Absturz dreimal neu starten, jeweils nach einer Minute; Zähler täglich zurück.
        Run($"failure {Name} reset= 86400 actions= restart/60000/restart/60000/restart/60000", out _);

        var started = Run($"start {Name}", out var e2);
        error = started || e2.Contains("1056") ? "" : e2;   // 1056 = läuft schon
        return error.Length == 0;
    }

    public static bool Exists() => Run($"query {Name}", out _);

    public static void Remove()
    {
        Run($"stop {Name}", out _);
        // Der Stopp ist asynchron; ein paar Sekunden warten, sonst schlägt delete mit 1072
        // ("für Löschung markiert") fehl und der Dienst bleibt als Leiche stehen.
        for (var i = 0; i < 10; i++)
        {
            if (!Run($"query {Name}", out var q) || q.Contains("STOPPED")) break;
            Thread.Sleep(1000);
        }
        Run($"delete {Name}", out _);
    }

    private static bool Run(string arguments, out string output)
    {
        output = "";
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = "sc.exe",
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
                output = "sc.exe konnte nicht gestartet werden";
                return false;
            }
            var stdout = proc.StandardOutput.ReadToEnd();
            var stderr = proc.StandardError.ReadToEnd();
            proc.WaitForExit(30000);
            output = (stdout + stderr).Trim();
            return proc.ExitCode == 0;
        }
        catch (Exception ex)
        {
            output = ex.Message;
            return false;
        }
    }
}
