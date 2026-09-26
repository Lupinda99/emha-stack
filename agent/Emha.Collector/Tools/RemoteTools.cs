using System.Diagnostics;
using System.Runtime.Versioning;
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
