using System.Diagnostics;
using System.Runtime.Versioning;
using System.ServiceProcess;
using System.Text.RegularExpressions;

namespace Emha.Collector.Tools;

// Dienste (Masterplan Kap. 84): anzeigen, starten, anhalten, neu starten, Starttyp ändern.
//
// Angezeigt wird aus WMI (Win32_Service), weil dort in EINER Abfrage steht, was der
// ServiceController nicht kennt: Anmeldekonto, PID, Beschreibung, verzögerter Start. Gesteuert
// wird über den ServiceController bzw. sc.exe — direkt beim Dienstmanager, nie über eine Shell.
[SupportedOSPlatform("windows")]
internal static class ServiceTools
{
    // Dieselbe Regel wie serverseitig (command-state.js SERVICE_NAME).
    public static readonly Regex ValidName = new(@"^[A-Za-z0-9_.\-]{1,80}$", RegexOptions.Compiled);

    // Dienste, deren Anhalten den Rechner unbenutzbar macht oder den Agenten selbst abschneidet.
    // Ein Techniker, der das wirklich will, hat dafür Remote Desktop oder das Terminal — über eine
    // Liste mit einem Knopf daneben soll es nicht aus Versehen passieren.
    private static readonly HashSet<string> Protected = new(StringComparer.OrdinalIgnoreCase)
    {
        ServiceInstaller.Name, "RpcSs", "RpcEptMapper", "DcomLaunch", "LSM", "SamSs", "Winmgmt",
        "EventLog", "PlugPlay", "Power", "BrokerInfrastructure", "CryptSvc", "Dhcp", "Dnscache", "nsi",
    };

    public static CommandRunner.Outcome List()
    {
        var items = new List<Dictionary<string, object?>>();
        foreach (var s in Wmi.Query("SELECT * FROM Win32_Service"))
        {
            using (s)
            {
                var start = Wmi.Str(s, "StartMode");
                var delayed = false;
                // SELECT * statt einer Spaltenliste: ältere Windows-Versionen kennen DelayedAutoStart
                // nicht, und eine unbekannte Spalte ließe die ganze Abfrage scheitern.
                delayed = Wmi.Bool(s, "DelayedAutoStart");
                items.Add(new()
                {
                    ["name"] = Wmi.Str(s, "Name"),
                    ["displayName"] = Wmi.Str(s, "DisplayName"),
                    ["state"] = Wmi.Str(s, "State"),
                    ["startup"] = start switch
                    {
                        "Auto" => delayed ? "delayed" : "auto",
                        "Manual" => "manual",
                        "Disabled" => "disabled",
                        "Boot" or "System" => "system",
                        _ => start.ToLowerInvariant(),
                    },
                    ["account"] = Wmi.Str(s, "StartName"),
                    ["pid"] = Wmi.Num(s, "ProcessId") is long pid && pid > 0 ? pid : null,
                    ["description"] = Trim(Wmi.Str(s, "Description"), 400),
                    ["protected"] = Protected.Contains(Wmi.Str(s, "Name")),
                });
            }
        }
        items.Sort((a, b) => string.Compare((string?)a["displayName"], (string?)b["displayName"], StringComparison.OrdinalIgnoreCase));
        var running = items.Count(i => (string?)i["state"] == "Running");
        return new CommandRunner.Outcome(true, 0, $"{items.Count} Dienste, {running} laufen", new { services = items });
    }

    public static CommandRunner.Outcome Control(string action, string name, CancellationToken ct)
    {
        if (!ValidName.IsMatch(name)) return new(false, 2, "Ungültiger Dienstname");
        if (action != "start" && Protected.Contains(name))
            return new(false, 2, $"{name} ist geschützt und wird über dieses Werkzeug nicht angehalten");

        using var sc = new ServiceController(name);
        var wait = TimeSpan.FromSeconds(60);
        switch (action)
        {
            case "start":
                if (sc.Status == ServiceControllerStatus.Running) return new(true, 0, $"{name} läuft bereits");
                sc.Start();
                sc.WaitForStatus(ServiceControllerStatus.Running, wait);
                return new(true, 0, $"{name} gestartet");
            case "stop":
                if (sc.Status == ServiceControllerStatus.Stopped) return new(true, 0, $"{name} ist bereits angehalten");
                if (!sc.CanStop) return new(false, 1, $"{name} lässt sich nicht anhalten");
                sc.Stop();
                sc.WaitForStatus(ServiceControllerStatus.Stopped, wait);
                return new(true, 0, $"{name} angehalten");
            case "restart":
                if (sc.Status is ServiceControllerStatus.Running or ServiceControllerStatus.StartPending)
                {
                    sc.Stop();
                    sc.WaitForStatus(ServiceControllerStatus.Stopped, wait);
                }
                // Zwischen Stoppen und Starten: ist die Zeit abgelaufen, den Dienst NICHT mehr
                // anfassen — sonst steht am Ende womöglich ein halb gestarteter Dienst, über den
                // niemand mehr etwas erfährt.
                ct.ThrowIfCancellationRequested();
                sc.Start();
                sc.WaitForStatus(ServiceControllerStatus.Running, wait);
                return new(true, 0, $"{name} neu gestartet");
            default:
                return new(false, 2, "Unbekannte Aktion");
        }
    }

    public static CommandRunner.Outcome SetStartup(string name, string startup)
    {
        if (!ValidName.IsMatch(name)) return new(false, 2, "Ungültiger Dienstname");
        if (Protected.Contains(name) && startup == "disabled")
            return new(false, 2, $"{name} ist geschützt und wird nicht deaktiviert");
        var value = startup switch
        {
            "auto" => "auto", "delayed" => "delayed-auto", "manual" => "demand", "disabled" => "disabled",
            _ => "",
        };
        if (value.Length == 0) return new(false, 2, "Unbekannter Starttyp");
        // sc.exe mit ArgumentList: jedes Argument wird einzeln übergeben, der Dienstname kann keine
        // weiteren Argumente einschleusen (und ist oben ohnehin auf harmlose Zeichen beschränkt).
        var psi = new ProcessStartInfo("sc.exe") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        psi.ArgumentList.Add("config");
        psi.ArgumentList.Add(name);
        psi.ArgumentList.Add("start=");
        psi.ArgumentList.Add(value);
        using var p = Process.Start(psi)!;
        var output = p.StandardOutput.ReadToEnd() + p.StandardError.ReadToEnd();
        p.WaitForExit(30000);
        return p.ExitCode == 0
            ? new(true, 0, $"Starttyp von {name}: {startup}")
            : new(false, p.ExitCode, Trim(output.Trim(), 2000));
    }

    private static string Trim(string s, int max) => s.Length <= max ? s : s[..max] + "…";
}
