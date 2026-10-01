using System.Diagnostics;
using System.Runtime.Versioning;
using System.ServiceProcess;
using System.Text.Json;
using Microsoft.Win32;

namespace Emha.Collector.Tools;

// Fernsteuerung (Masterplan Kap. 26, 76): den MeshCentral-Agenten installieren und seine Kennung
// melden. Die Sitzung selbst läuft danach direkt zwischen Browser und MeshCentral — der EMHA-Agent
// ist daran nicht beteiligt (Kap. 75: kein Remote Desktop über die normale Warteschlange).
//
// Die Installationsdatei kommt von remote.<DOMAIN>; welche Adresse erlaubt ist, prüft der Server
// beim Anlegen (command-state.js) und hier noch einmal: nur https, nur der Pfad /meshagents, nur
// derselbe Host wie der EMHA-Server mit "remote." davor.
[SupportedOSPlatform("windows")]
internal static class RemoteTools
{
    private static string MeshExe => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Mesh Agent", "MeshAgent.exe");

    public static async Task<CommandRunner.Outcome> InstallAsync(JsonElement pars, string serverUrl, CancellationToken ct)
    {
        var url = CommandRunner.Str(pars, "url");
        if (!AllowedUrl(url, serverUrl)) return new(false, 2, "Unzulässige Adresse für die Installationsdatei");
        var dir = Path.Combine(Config.DataDir, "remote");
        Directory.CreateDirectory(dir);
        var exe = Path.Combine(dir, "meshagent-setup.exe");
        using (var http = new HttpClient { Timeout = TimeSpan.FromMinutes(5) })
        {
            http.DefaultRequestHeaders.UserAgent.ParseAdd($"EmhaCollector/{Program.Version}");
            await using var src = await http.GetStreamAsync(url, ct);
            await using var dst = new FileStream(exe, FileMode.Create, FileAccess.Write);
            await src.CopyToAsync(dst, ct);
        }
        if (new FileInfo(exe).Length < 100_000) return new(false, 1, "Installationsdatei unvollständig");

        // Vorhandene Installation (andere Gruppe, alter Stand) zuerst entfernen — sonst bliebe sie
        // in ihrer alten Gruppe, und die Einwilligungsregel der Richtlinie gälte nicht.
        if (File.Exists(MeshExe)) Run(MeshExe, "-fulluninstall", TimeSpan.FromMinutes(2));
        var code = Run(exe, "-fullinstall", TimeSpan.FromMinutes(5));
        try { File.Delete(exe); } catch { }
        if (code != 0 && !File.Exists(MeshExe)) return new(false, code, $"Installation fehlgeschlagen (Exitcode {code})");

        // Die Kennung entsteht beim ersten Start; kurz warten.
        var nodeId = "";
        for (var i = 0; i < 20 && nodeId.Length == 0; i++)
        {
            await Task.Delay(TimeSpan.FromSeconds(3), ct);
            nodeId = NodeId();
        }
        if (nodeId.Length == 0) return new(false, 1, "Fernsteuerung installiert, aber ihre Kennung ist noch nicht lesbar — erneut versuchen");
        return new(true, 0, "Fernsteuerung eingerichtet", new { nodeId });
    }

    public static CommandRunner.Outcome Uninstall()
    {
        if (!File.Exists(MeshExe)) return new(true, 0, "Fernsteuerung war nicht installiert");
        var code = Run(MeshExe, "-fulluninstall", TimeSpan.FromMinutes(2));
        return new(code == 0 || !File.Exists(MeshExe), code, "Fernsteuerung entfernt");
    }

    // Seit 2.7.4: alle offenen Fernsteuerungs-Sitzungen auf diesem Gerät beenden (REMOTE_RESET).
    // MeshCentral kann eine laufende Sitzung ohne seinen Desktop-Multiplexer nicht selbst trennen —
    // und der schließt die direkte Verbindung (WebRTC) aus. Der Neustart des Mesh-Agent-Dienstes
    // beendet jede Sitzung, auch direkte und die anderer Techniker; danach verbindet sich der
    // Mesh-Agent neu, und hinein kommt nur, wer noch ein gültiges Recht hat (das setzt doku).
    // Der Dienst wird über seinen Programmpfad gefunden, nicht über den Namen „Mesh Agent".
    public static CommandRunner.Outcome Reset()
    {
        if (!File.Exists(MeshExe)) return new(true, 0, "Fernsteuerung ist nicht installiert — keine Sitzung offen");
        var name = MeshServiceName();
        if (name is null) return new(false, 1, "Dienst der Fernsteuerung nicht gefunden");
        var wait = TimeSpan.FromSeconds(30);
        using var sc = new ServiceController(name);
        try
        {
            if (sc.Status != ServiceControllerStatus.Stopped)
            {
                sc.Stop();
                sc.WaitForStatus(ServiceControllerStatus.Stopped, wait);
            }
        }
        catch (Exception ex) when (ex is System.ServiceProcess.TimeoutException or InvalidOperationException)
        {
            Config.Log($"REMOTE_RESET: Dienst {name} hält nicht sauber an ({ex.Message}) — Prozesse werden beendet");
        }
        // Hilfsprozesse in den Benutzersitzungen (Bildschirm, Konsole) und ein hängender Dienst.
        var killed = KillMeshProcesses();
        // Immer wieder starten: angehalten wäre die Fernsteuerung bis zum nächsten Neustart des
        // Rechners tot. Nach dem Beenden der Prozesse braucht der Dienstmanager einen Moment, bis
        // er „angehalten" meldet — darum warten und den Start ein paar Mal versuchen. Startet die
        // Wiederherstellung des Dienstes ihn schon selbst, ist das recht.
        try { sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(15)); }
        catch (System.ServiceProcess.TimeoutException) { }
        Exception? last = null;
        for (var attempt = 0; attempt < 5; attempt++)
        {
            sc.Refresh();
            if (sc.Status is ServiceControllerStatus.Running or ServiceControllerStatus.StartPending) { last = null; break; }
            try { sc.Start(); last = null; break; }
            catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception)
            {
                last = ex;
                Thread.Sleep(TimeSpan.FromSeconds(3));
            }
        }
        if (last is not null) return new(false, 1, $"Sitzungen getrennt, aber {name} startet nicht wieder: {last.Message}");
        sc.WaitForStatus(ServiceControllerStatus.Running, wait);
        var text = killed > 0 ? $"Sitzungen getrennt: {name} neu gestartet, {killed} Prozess(e) beendet" : $"Sitzungen getrennt: {name} neu gestartet";
        Config.Log($"REMOTE_RESET: {text}");
        return new(true, 0, text);
    }

    private static string? MeshServiceName()
    {
        using var services = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services");
        if (services is null) return null;
        foreach (var name in services.GetSubKeyNames())
        {
            using var key = services.OpenSubKey(name);
            var image = (key?.GetValue("ImagePath") as string ?? "").Trim().Trim('"');
            if (image.StartsWith(MeshExe, StringComparison.OrdinalIgnoreCase)) return name;
        }
        return null;
    }

    private static int KillMeshProcesses()
    {
        var killed = 0;
        foreach (var p in Process.GetProcessesByName("MeshAgent"))
        {
            using (p)
            {
                try
                {
                    var path = p.MainModule?.FileName ?? "";
                    if (!string.Equals(path, MeshExe, StringComparison.OrdinalIgnoreCase)) continue;
                    p.Kill(true);
                    p.WaitForExit(10000);
                    killed++;
                }
                catch (Exception ex)
                {
                    Config.Log($"REMOTE_RESET: Prozess {p.Id} nicht beendet ({ex.Message})");
                }
            }
        }
        return killed;
    }

    // "MeshAgent.exe -nodeid" gibt die Kennung aus, unter der MeshCentral das Gerät führt.
    private static string NodeId()
    {
        if (!File.Exists(MeshExe)) return "";
        try
        {
            var psi = new ProcessStartInfo(MeshExe) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
            psi.ArgumentList.Add("-nodeid");
            using var p = Process.Start(psi)!;
            var text = p.StandardOutput.ReadToEnd().Trim();
            p.WaitForExit(10000);
            return System.Text.RegularExpressions.Regex.IsMatch(text, "^[A-Za-z0-9@$+/=_-]{10,120}$") ? text : "";
        }
        catch
        {
            return "";
        }
    }

    private static int Run(string file, string arg, TimeSpan limit)
    {
        var psi = new ProcessStartInfo(file) { UseShellExecute = false, CreateNoWindow = true };
        psi.ArgumentList.Add(arg);
        using var p = Process.Start(psi)!;
        ProcessJobs.Track(p);   // 2.7: Abbruch erreicht auch den Installer
        if (!p.WaitForExit((int)limit.TotalMilliseconds)) { try { p.Kill(true); } catch { } return -1; }
        return p.ExitCode;
    }

    internal static bool AllowedUrl(string url, string serverUrl)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || u.Scheme != Uri.UriSchemeHttps) return false;
        if (!Uri.TryCreate(serverUrl, UriKind.Absolute, out var s)) return false;
        // doku.<domain> → remote.<domain>
        var host = s.Host;
        var dot = host.IndexOf('.');
        var expected = dot > 0 ? "remote" + host[dot..] : "";
        return string.Equals(u.Host, expected, StringComparison.OrdinalIgnoreCase) && u.AbsolutePath == "/meshagents";
    }
}
