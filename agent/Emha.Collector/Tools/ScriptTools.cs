using System.Diagnostics;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Emha.Collector.Tools;

// Skripte und Befehle (Masterplan Kap. 20, 86 "Job Mode", 87, 88).
//
// Das ist die eine Stelle im Agenten, die fremden Code ausführt — als SYSTEM. Deshalb:
//   - nur mit Richtlinie scriptsEnabled (CommandRunner prüft vor dem Aufruf),
//   - ein Skript aus der Bibliothek läuft nur, wenn der SHA-256 des gelieferten Texts genau dem
//     Hash entspricht, den der Befehl nennt (und den der Server bei der Freigabe gespeichert hat),
//   - Zeitlimit mit Abbruch des ganzen Prozessbaums,
//   - Ausgabe begrenzt (die letzten 256 KB bleiben, gemeldet werden 16 KB),
//   - geheime Parameter nur als Umgebungsvariablen dieses einen Prozesses, nie in einer Datei,
//     nie in der Befehlszeile (die sieht jeder lokale Administrator in der Prozessliste), nie im Log.
[SupportedOSPlatform("windows")]
internal static class ScriptTools
{
    private const int KeepChars = 256 * 1024;

    // Kommentare und Leerzeilen am Anfang überspringen, dann param(…), [CmdletBinding(…)] oder using.
    private static readonly System.Text.RegularExpressions.Regex HeaderPattern = new(
        @"^﻿?\s*(?:(?:#[^\n]*|<#[\s\S]*?#>)\s*)*(?:using\s|\[CmdletBinding|param\s*\()",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.Compiled);

    private static string RunDir => Path.Combine(Config.DataDir, "run");

    public static async Task<CommandRunner.Outcome> RunLibraryScriptAsync(string commandId, JsonElement pars, JsonElement command, CancellationToken ct)
    {
        if (command.ValueKind != JsonValueKind.Object || !command.TryGetProperty("script", out var script) || script.ValueKind != JsonValueKind.Object)
            return new(false, 2, "Skripttext fehlt in der Zustellung");
        var expected = CommandRunner.Str(pars, "sha256");
        var body = script.TryGetProperty("body", out var b) ? b.GetString() ?? "" : "";
        var language = script.TryGetProperty("language", out var l) ? l.GetString() ?? "" : "";
        var actual = Sha256(body);
        // Kap. 87: der Hash im Befehl ist der der freigegebenen Version. Passt der gelieferte Text
        // nicht dazu, wird NICHTS ausgeführt — egal, woran es liegt.
        if (expected.Length != 64 || !string.Equals(expected, actual, StringComparison.OrdinalIgnoreCase))
            return new(false, 6, "Prüfsumme des Skripts stimmt nicht — nicht ausgeführt");

        var timeout = script.TryGetProperty("timeoutSeconds", out var ts) && ts.TryGetInt32(out var sec) ? sec : 300;
        var types = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (script.TryGetProperty("parameters", out var ps) && ps.ValueKind == JsonValueKind.Array)
        {
            foreach (var p in ps.EnumerateArray())
            {
                var n = p.TryGetProperty("name", out var pn) ? pn.GetString() ?? "" : "";
                var t = p.TryGetProperty("type", out var pt) ? pt.GetString() ?? "string" : "string";
                if (n.Length > 0) types[n] = t;
            }
        }
        var runAs = Core.ToolRules.ParseRunAs(CommandRunner.Str(pars, "runAs"));
        if (runAs == Core.ToolRules.RunAs.Invalid) return new(false, 2, "Unbekannter Ausführungskontext (runAs)");
        var secrets = command.TryGetProperty("secrets", out var s) ? s : default;
        // Geheime Parameter nie in einen Benutzerprozess: der Benutzer kann dessen Umgebung lesen.
        // doku lehnt das schon beim Anlegen ab (command-queue.js); hier die zweite Sperre.
        if (runAs == Core.ToolRules.RunAs.User && secrets.ValueKind == JsonValueKind.Object && secrets.EnumerateObject().Any())
            return new(false, 2, "Skripte mit geheimen Parametern laufen nur als SYSTEM");
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        Collect(pars.ValueKind == JsonValueKind.Object && pars.TryGetProperty("args", out var args) ? args : default, values);
        Collect(secrets, values);
        return await RunAsync(commandId, language, body, values, types, TimeSpan.FromSeconds(Math.Clamp(timeout, 10, 4 * 3600)), ct,
            runAs == Core.ToolRules.RunAs.User);
    }

    public static Task<CommandRunner.Outcome> RunCommandAsync(string commandId, string language, JsonElement pars, CancellationToken ct)
    {
        var body = CommandRunner.Str(pars, "command");
        if (body.Trim().Length == 0) return Task.FromResult(new CommandRunner.Outcome(false, 2, "Kein Befehl angegeben"));
        var runAs = Core.ToolRules.ParseRunAs(CommandRunner.Str(pars, "runAs"));
        if (runAs == Core.ToolRules.RunAs.Invalid) return Task.FromResult(new CommandRunner.Outcome(false, 2, "Unbekannter Ausführungskontext (runAs)"));
        var timeout = CommandRunner.Int(pars, "timeoutSeconds") ?? 300;
        return RunAsync(commandId, language, body, new(), new(), TimeSpan.FromSeconds(Math.Clamp(timeout, 10, 3600)), ct,
            runAs == Core.ToolRules.RunAs.User);
    }

    // Seit 2.8: ein im Agenten mitgeliefertes Skript (Köder-Isolation: Resources/isolate-device.ps1,
    // byte-gleich mit der Bibliotheksfassung). Derselbe Weg wie RUN_SCRIPT ohne param()-Kopf: die
    // Werte kommen als Variablen aus der Umgebung dieses einen Prozesses.
    internal static Task<CommandRunner.Outcome> RunBundledAsync(string runId, string body, Dictionary<string, string> values, TimeSpan timeout, CancellationToken ct) =>
        RunAsync(runId, "powershell", body, values, new(StringComparer.OrdinalIgnoreCase), timeout, ct);

    private static void Collect(JsonElement obj, Dictionary<string, string> into)
    {
        if (obj.ValueKind != JsonValueKind.Object) return;
        foreach (var p in obj.EnumerateObject())
        {
            // Dieselbe Namensregel wie serverseitig (scripts.js PARAM_NAME) — ein Name wird zur
            // Umgebungsvariable und in PowerShell zur Variable.
            if (!System.Text.RegularExpressions.Regex.IsMatch(p.Name, "^[A-Za-z][A-Za-z0-9_]{0,39}$")) continue;
            into[p.Name] = p.Value.ValueKind switch
            {
                JsonValueKind.String => p.Value.GetString() ?? "",
                JsonValueKind.True => "true",
                JsonValueKind.False => "false",
                JsonValueKind.Number => p.Value.GetRawText(),
                _ => "",
            };
        }
    }

    internal static string Sha256(string text) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    private static async Task<CommandRunner.Outcome> RunAsync(string commandId, string language, string body,
        Dictionary<string, string> values, Dictionary<string, string> types, TimeSpan timeout, CancellationToken ct, bool asUser = false)
    {
        if (language is not ("powershell" or "cmd")) return new(false, 2, $"Unbekannte Sprache {language}");
        Config.EnsureDataDir();
        Directory.CreateDirectory(RunDir);
        var safeId = new string(commandId.Where(char.IsLetterOrDigit).Take(40).ToArray());
        // Seit 2.9 (runAs "user"): in der aktiven Benutzersitzung. Ohne angemeldeten Benutzer nichts
        // ausführen — schon gar nicht ersatzweise als SYSTEM.
        UserRun.Session? session = null;
        string? userDir = null;
        if (asUser)
        {
            session = UserRun.ActiveSession(out var why);
            if (session is null) return new(false, 2, why ?? "Kein angemeldeter Benutzer — nicht ausgeführt");
            // Der Datenordner des Agenten ist für Benutzer gesperrt; das Skript liegt deshalb in einem
            // eigenen Ordner, den nur dieser Benutzer (und SYSTEM/Administratoren) lesen darf.
            userDir = UserRun.UserReadableDir(session, safeId);
        }
        var file = Path.Combine(userDir ?? RunDir, $"{safeId}{(language == "powershell" ? ".ps1" : ".cmd")}");
        try
        {
            ProcessStartInfo psi;
            if (language == "powershell")
            {
                // Beginnt das Skript mit param(…), [CmdletBinding()] oder using, darf davor nichts
                // stehen (Review 2026-09-23, Befund 10) — dann bekommt es seine Werte als benannte
                // Argumente, wie beim Aufruf von Hand. Geheime Werte gehen auch dann NUR über die
                // Umgebung ($env:EMHA_NAME), nie in die Befehlszeile, die jeder lokale Administrator
                // in der Prozessliste sieht.
                var hasHeader = HeaderPattern.IsMatch(body);
                var script = new StringBuilder();
                if (!hasHeader)
                {
                    // Vorspann: Ausgabe als UTF-8 und die Parameter als typisierte Variablen. Der
                    // Wert kommt aus der Umgebung, nicht aus dem Skripttext — ein Parameterwert kann
                    // so nie zu Code werden.
                    script.AppendLine("[Console]::OutputEncoding = [System.Text.Encoding]::UTF8");
                    script.AppendLine("$ErrorActionPreference = 'Continue'");
                    foreach (var name in values.Keys)
                    {
                        var type = types.TryGetValue(name, out var t) ? t : "string";
                        var env = $"[Environment]::GetEnvironmentVariable('EMHA_{name.ToUpperInvariant()}')";
                        script.AppendLine(type switch
                        {
                            "number" => $"${name} = [double]{env}",
                            "boolean" => $"${name} = ({env} -eq 'true')",
                            _ => $"${name} = {env}",
                        });
                    }
                }
                script.Append(body);
                // UTF-8 MIT BOM: Windows PowerShell 5.1 liest eine Datei ohne BOM als ANSI, und jeder
                // Umlaut im Skript würde verstümmelt.
                await File.WriteAllTextAsync(file, script.ToString(), new UTF8Encoding(true), ct);
                psi = new ProcessStartInfo("powershell.exe");
                foreach (var a in new[] { "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file })
                    psi.ArgumentList.Add(a);
                if (hasHeader)
                {
                    foreach (var (name, value) in values)
                    {
                        var type = types.TryGetValue(name, out var t) ? t : "string";
                        if (type == "secret") continue;
                        // -Name:$true bzw. -Name:$false bindet auch einen [switch] richtig.
                        psi.ArgumentList.Add(type == "boolean" ? $"-{name}:${(value == "true" ? "true" : "false")}" : $"-{name}");
                        if (type != "boolean") psi.ArgumentList.Add(value);
                    }
                }
            }
            else
            {
                // cmd.exe liest Batchdateien in der OEM-Codepage; chcp 65001 zuerst, dann passt UTF-8.
                await File.WriteAllTextAsync(file, "@chcp 65001 >nul\r\n" + body, new UTF8Encoding(false), ct);
                psi = new ProcessStartInfo("cmd.exe");
                foreach (var a in new[] { "/d", "/c", file }) psi.ArgumentList.Add(a);
            }
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.RedirectStandardInput = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            psi.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            if (session is not null)
            {
                var env = values.ToDictionary(kv => $"EMHA_{kv.Key.ToUpperInvariant()}", kv => kv.Value);
                var exe = Path.Combine(Environment.SystemDirectory, psi.FileName == "cmd.exe" ? "cmd.exe" : @"WindowsPowerShell\v1.0\powershell.exe");
                var sw0 = Stopwatch.StartNew();
                var r = await UserRun.RunCapturedAsync(session, exe, psi.ArgumentList.ToList(), env, psi.WorkingDirectory, timeout, KeepChars, ct);
                var out0 = r.Output.Length > 16000 ? "…(gekürzt)\n" + r.Output[^15900..] : r.Output;
                var secs = Math.Round(sw0.Elapsed.TotalSeconds, 1);
                var who = $"[als {session.User}, Sitzung {session.Id}]";
                if (r.Cancelled) return new(false, 4, $"{who} Abgebrochen nach {secs} s — Prozessbaum beendet.\n{out0}");
                if (r.TimedOut) return new(false, 4, $"{who} Zeitlimit von {timeout.TotalSeconds:0} s erreicht — abgebrochen.\n{out0}");
                return new(r.ExitCode == 0, r.ExitCode, $"{who}\n" + (out0.Length > 0 ? out0 : $"(keine Ausgabe, Exitcode {r.ExitCode}, {secs} s)"));
            }
            foreach (var (name, value) in values) psi.Environment[$"EMHA_{name.ToUpperInvariant()}"] = value;

            var output = new StringBuilder();
            var gate = new object();
            void Append(string? line)
            {
                if (line is null) return;
                lock (gate)
                {
                    output.AppendLine(line);
                    if (output.Length > KeepChars * 2) output.Remove(0, output.Length - KeepChars);
                }
            }

            using var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            proc.OutputDataReceived += (_, e) => Append(e.Data);
            proc.ErrorDataReceived += (_, e) => Append(e.Data);
            var sw = Stopwatch.StartNew();
            proc.Start();
            ProcessJobs.Track(proc);   // 2.7: CANCEL_COMMAND beendet auch nachgestartete Prozesse
            proc.StandardInput.Close();      // nichts wartet auf eine Eingabe, die nie kommt
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();

            using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
            limit.CancelAfter(timeout);
            var timedOut = false;
            try
            {
                await proc.WaitForExitAsync(limit.Token);
            }
            catch (OperationCanceledException)
            {
                timedOut = true;
                try { proc.Kill(entireProcessTree: true); } catch { }
                try { proc.WaitForExit(5000); } catch { }
            }
            // Nachlaufende Ausgabe einsammeln (WaitForExit ohne Argument wartet auf die Streams).
            if (!timedOut) proc.WaitForExit();

            string text;
            lock (gate) text = output.ToString().TrimEnd();
            if (text.Length > 16000) text = "…(gekürzt)\n" + text[^15900..];
            var seconds = Math.Round(sw.Elapsed.TotalSeconds, 1);
            // Seit 2.7 unterschieden: eigenes Zeitlimit des Skripts oder Abbruch von außen
            // (CANCEL_COMMAND bzw. Frist des Befehls) — der Aufrufer meldet Letzteres als "cancelled".
            if (timedOut && ct.IsCancellationRequested)
                return new(false, 4, $"Abgebrochen nach {seconds} s — Prozessbaum beendet.\n{text}");
            if (timedOut)
                return new(false, 4, $"Zeitlimit von {timeout.TotalSeconds:0} s erreicht — abgebrochen.\n{text}");
            var code = proc.ExitCode;
            return new(code == 0, code, text.Length > 0 ? text : $"(keine Ausgabe, Exitcode {code}, {seconds} s)");
        }
        finally
        {
            try { if (File.Exists(file)) File.Delete(file); } catch { }
            try { if (userDir is not null && Directory.Exists(userDir)) Directory.Delete(userDir, recursive: true); } catch { }
        }
    }
}
