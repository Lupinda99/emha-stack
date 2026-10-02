using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;

namespace Emha.Collector.Tools;

// Live-Terminal (Masterplan Kap. 86, Interactive Mode).
//
// TERMINAL_OPEN startet nur die Sitzung und meldet sofort "läuft". Danach arbeitet die Sitzung im
// Hintergrund über den Terminal-Kanal des Servers (terminal-routes.js), nicht über die
// Befehlswarteschlange:
//   Eingabe   Long-Poll GET …/terminal/<id>/input → Zeilen in die Standardeingabe der Shell
//   Ausgabe   gesammelt und höchstens zweimal pro Sekunde POST …/terminal/<id>/output
// Ohne Pseudo-Konsole: PowerShell liest Befehle zeilenweise von der Standardeingabe ("-Command -"),
// cmd.exe genauso. Interaktive Programme, die ein echtes Konsolenfenster brauchen (edit, ssh mit
// Passwortabfrage), gehen so nicht — dafür gibt es Remote Desktop.
//
// Signierte Befehle (2.8): geprüft wird nur die Sitzungsöffnung — TERMINAL_OPEN ist
// signaturpflichtig und läuft vorher durch CommandRunner.CheckSignature. Die Zeilen danach kommen
// unsigniert über den Server; eine offene Sitzung auf einem übernommenen Server ist voller Zugriff
// (bekannte Grenze von Signaturformat v1, deshalb kurze Ablaufzeit und höchstens drei Sitzungen).
[SupportedOSPlatform("windows")]
internal static class TerminalTools
{
    private static int _open;
    private const int MaxSessions = 3;

    public static CommandRunner.Outcome Open(ApiClient api, string credential, JsonElement pars)
    {
        var sid = CommandRunner.Str(pars, "sessionId");
        var shell = CommandRunner.Str(pars, "shell") == "cmd" ? "cmd" : "powershell";
        if (sid.Length != 36) return new(false, 2, "Ungültige Sitzung");
        if (Interlocked.Increment(ref _open) > MaxSessions)
        {
            Interlocked.Decrement(ref _open);
            return new(false, 2, $"Schon {MaxSessions} Terminals offen");
        }
        _ = Task.Run(async () =>
        {
            try { await RunAsync(api, credential, sid, shell); }
            catch (Exception ex) { Config.Log($"Terminal {sid[..8]}: {ex.Message}"); }
            finally { Interlocked.Decrement(ref _open); }
        });
        return new(true, 0, $"Terminal ({shell}) gestartet");
    }

    private static async Task RunAsync(ApiClient api, string credential, string sid, string shell)
    {
        var psi = shell == "powershell"
            ? new ProcessStartInfo("powershell.exe")
            : new ProcessStartInfo("cmd.exe");
        if (shell == "powershell")
            foreach (var a in new[] { "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-" }) psi.ArgumentList.Add(a);
        else
            foreach (var a in new[] { "/Q", "/K", "chcp 65001 >nul" }) psi.ArgumentList.Add(a);
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardInput = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;
        psi.StandardInputEncoding = new UTF8Encoding(false);
        psi.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.Windows);

        using var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
        var buffer = new StringBuilder();
        var gate = new object();
        void Append(string? s) { if (s is null) return; lock (gate) { buffer.Append(s).Append('\n'); if (buffer.Length > 256 * 1024) buffer.Remove(0, buffer.Length - 256 * 1024); } }
        proc.OutputDataReceived += (_, e) => Append(e.Data);
        proc.ErrorDataReceived += (_, e) => Append(e.Data);
        proc.Start();
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        if (shell == "powershell")
        {
            // Ausgabe als UTF-8 und ein sichtbarer Hinweis, wo man ist.
            await proc.StandardInput.WriteLineAsync("[Console]::OutputEncoding=[Text.Encoding]::UTF8; \"PowerShell $($PSVersionTable.PSVersion) auf $env:COMPUTERNAME als $(whoami)\"");
        }
        else
        {
            await proc.StandardInput.WriteLineAsync("echo cmd auf %COMPUTERNAME% & ver");
        }
        await proc.StandardInput.FlushAsync();
        Config.Log($"Terminal {sid[..8]} ({shell}) geöffnet");

        using var stop = new CancellationTokenSource();
        var reason = "Shell beendet";

        // Ausgabe an den Server: höchstens alle 400 ms, damit ein "dir /s" nicht tausend Anfragen
        // auslöst — und damit die Ratenbegrenzung des Terminal-Kanals nie erreicht wird.
        var sender = Task.Run(async () =>
        {
            while (!stop.IsCancellationRequested)
            {
                try { await Task.Delay(400, stop.Token); } catch (OperationCanceledException) { }
                string text;
                lock (gate) { text = buffer.ToString(); buffer.Clear(); }
                if (text.Length == 0) continue;
                var r = await api.PostJsonAsync(credential, $"/api/agent/v1/terminal/{sid}/output", JsonSerializer.Serialize(new { text }));
                if (r.Ok && r.Body.Contains("\"closed\":true")) { reason = "vom Server beendet"; stop.Cancel(); }
            }
        });

        // Eingabe vom Server: Long-Poll. Endet, wenn der Server "closed" meldet, die Shell endet
        // oder eine Viertelstunde lang gar nichts passiert (das regelt der Server).
        var failures = 0;
        while (!stop.IsCancellationRequested && !proc.HasExited)
        {
            var r = await api.GetAsync(credential, $"/api/agent/v1/terminal/{sid}/input?wait=20", TimeSpan.FromSeconds(45));
            if (!r.Ok)
            {
                if (++failures > 10) { reason = "Verbindung zum Server verloren"; break; }
                await Task.Delay(TimeSpan.FromSeconds(3));
                continue;
            }
            failures = 0;
            using var doc = JsonDocument.Parse(r.Body);
            if (doc.RootElement.TryGetProperty("lines", out var lines))
            {
                foreach (var l in lines.EnumerateArray())
                {
                    var line = l.GetString() ?? "";
                    // Strg+C aus dem Browser: die laufende Pipeline abbrechen geht ohne Konsole nicht
                    // sauber — die Sitzung wird beendet, der Techniker öffnet eine neue.
                    if (line == "\u0003") { reason = "Abbruch (Strg+C)"; stop.Cancel(); break; }
                    await proc.StandardInput.WriteLineAsync(line);
                }
                await proc.StandardInput.FlushAsync();
            }
            if (doc.RootElement.TryGetProperty("closed", out var c) && c.ValueKind == JsonValueKind.True)
            {
                reason = "vom Benutzer beendet";
                break;
            }
        }

        stop.Cancel();
        try { if (!proc.HasExited) proc.Kill(entireProcessTree: true); } catch { }
        try { await sender; } catch { }
        // Letzte Ausgabe noch zustellen.
        string rest;
        lock (gate) rest = buffer.ToString();
        if (rest.Length > 0) await api.PostJsonAsync(credential, $"/api/agent/v1/terminal/{sid}/output", JsonSerializer.Serialize(new { text = rest }));
        await api.PostJsonAsync(credential, $"/api/agent/v1/terminal/{sid}/closed", JsonSerializer.Serialize(new { reason }));
        Config.Log($"Terminal {sid[..8]} geschlossen: {reason}");
    }
}
