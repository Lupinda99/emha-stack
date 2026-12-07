using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;

namespace Emha.Collector.Tools;

// Aufgabenplanung am Gerät (Agent 2.9, Paket B — Abgleich Nr. 33): TASK_LIST, TASK_RUN, TASK_ENABLE,
// TASK_DELETE, TASK_CREATE.
//
// Lesen über Get-ScheduledTask/Get-ScheduledTaskInfo als JSON (sprachunabhängig — „schtasks /query"
// liefert auf deutschem Windows deutsche Spaltennamen und Datumsformate). Ändern über schtasks.exe mit
// getrennten Argumenten (ArgumentList, keine zusammengesetzte Zeile), Anlegen aus einer XML, die
// Core/TaskXml.cs baut. Regeln (was geändert/gelöscht werden darf, wo angelegt wird): Core/ToolRules.cs.
[SupportedOSPlatform("windows")]
internal static class TaskTools
{
    public static CommandRunner.Outcome List(bool includeMicrosoft, CancellationToken ct)
    {
        // Zustand/RunLevel als Text ([string]): ConvertTo-Json schreibt Aufzählungen sonst als Zahl.
        var filter = includeMicrosoft ? "" : " | Where-Object { $_.TaskPath -notlike '\\Microsoft\\*' }";
        var script =
            "Get-ScheduledTask" + filter + " | ForEach-Object { $t = $_; $i = $null; " +
            "try { $i = $t | Get-ScheduledTaskInfo -ErrorAction Stop } catch { } ; " +
            "[pscustomobject]@{ path = $t.TaskPath; name = $t.TaskName; state = [string]$t.State; author = [string]$t.Author; " +
            "user = [string]$t.Principal.UserId; group = [string]$t.Principal.GroupId; runLevel = [string]$t.Principal.RunLevel; " +
            "actions = @($t.Actions | ForEach-Object { [pscustomobject]@{ execute = [string]$_.Execute; arguments = [string]$_.Arguments; classId = [string]$_.ClassId } }); " +
            "triggers = @($t.Triggers | ForEach-Object { [pscustomobject]@{ kind = [string]$_.CimClass.CimClassName; start = [string]$_.StartBoundary; " +
            "enabled = [bool]$_.Enabled; daysInterval = $_.DaysInterval; daysOfWeek = $_.DaysOfWeek; userId = [string]$_.UserId; repetition = [string]$_.Repetition.Interval } }); " +
            "lastRun = $(if ($i -and $i.LastRunTime) { $i.LastRunTime.ToUniversalTime().ToString('o') } else { $null }); " +
            "nextRun = $(if ($i -and $i.NextRunTime) { $i.NextRunTime.ToUniversalTime().ToString('o') } else { $null }); " +
            "lastResult = $(if ($i) { [int64]$i.LastTaskResult } else { $null }) } }";
        var json = PowerShellRunner.Run(script, TimeSpan.FromSeconds(100), out var error, ct);
        if (json is null) return new(false, 1, $"Aufgaben nicht lesbar: {error}");
        var tasks = Core.TaskXml.Parse(json.Value);
        // Review Paket B Nr. 13: TASK_CREATE prüft die Rechte am Programm nur beim Anlegen. Hier für jede
        // SYSTEM-Aufgabe erneut — wird das Programm (oder ein Ordner darüber) später für Nicht-Admins
        // beschreibbar, steht das als Hinweis in der Liste. Nur lesen, nichts ändern.
        var writable = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (taskPath, exe) in Core.TaskXml.SystemExecutables(json.Value, Environment.ExpandEnvironmentVariables))
        {
            if (ct.IsCancellationRequested) break;
            if (!File.Exists(exe)) continue;
            var why = ProcessTools.WritableByNonAdmins(exe);
            if (why.Length > 0) writable[taskPath] = why.Replace(" — nicht gestartet", "");
        }
        var list = tasks.Take(1500).Select(t => new
        {
            path = t.Path, folder = t.Folder, name = t.Name, state = t.State, runAs = t.RunAs, highest = t.Highest,
            trigger = t.Trigger, action = t.Action, lastRun = t.LastRun, nextRun = t.NextRun, lastResult = t.LastResult,
            resultText = t.ResultText, author = t.Author, @protected = t.Protected,
            writable = writable.TryGetValue(t.Path, out var w) ? w : null,
        }).ToList();
        return new(true, 0, $"{list.Count} Aufgaben{(includeMicrosoft ? "" : " (ohne \\Microsoft\\)")}", new { tasks = list, includeMicrosoft });
    }

    public static CommandRunner.Outcome Run(string path) => Change(path, "run", "/Run", "gestartet");

    public static CommandRunner.Outcome Enable(string path, bool enabled) =>
        Change(path, enabled ? "enable" : "disable", "/Change", enabled ? "eingeschaltet" : "ausgeschaltet", enabled ? "/ENABLE" : "/DISABLE");

    public static CommandRunner.Outcome Delete(string path) => Change(path, "delete", "/Delete", "gelöscht", "/F");

    private static CommandRunner.Outcome Change(string path, string action, string verb, string done, params string[] extra)
    {
        var why = Core.ToolRules.TaskChangeAllowed(path, action);
        if (why.Length > 0) return new(false, 2, why);
        var args = new List<string> { verb, "/TN", path };
        args.AddRange(extra);
        var (code, output) = Schtasks(args);
        return code == 0 ? new(true, 0, $"Aufgabe {path} {done}") : new(false, code, $"schtasks: {output}");
    }

    public static CommandRunner.Outcome Create(JsonElement pars)
    {
        var name = CommandRunner.Str(pars, "name");
        var folder = CommandRunner.Str(pars, "folder");
        var path = Core.ToolRules.TaskCreatePath(name, folder);
        if (path is null) return new(false, 2, "Ungültiger Name oder Ordner");
        var command = CommandRunner.Str(pars, "command").Trim();   // geprüfter = benutzter Wert (Review Nr. 12)
        var why = Core.ToolRules.ExeAllowed(command, ProcessTools.AllowedRoots());
        if (why.Length > 0) return new(false, 2, why);
        if (!File.Exists(command)) return new(false, 2, "Programm nicht gefunden");
        var writable = ProcessTools.WritableByNonAdmins(command);
        if (writable.Length > 0) return new(false, 2, writable);
        var spec = new Core.TaskXml.CreateSpec(CommandRunner.Str(pars, "trigger"), CommandRunner.Str(pars, "time"), CommandRunner.Str(pars, "date"),
            CommandRunner.Str(pars, "day"), command, CommandRunner.Str(pars, "args"), CommandRunner.Str(pars, "runAs"), CommandRunner.Bool(pars, "highest"));
        var (xml, error) = Core.TaskXml.Build(spec, DateTime.Now, $"{Brand.Name} Fernwartung");
        if (xml is null) return new(false, 2, error);
        Config.EnsureDataDir();
        var file = Path.Combine(Config.DataDir, $"task-{Guid.NewGuid():N}.xml");
        try
        {
            File.WriteAllText(file, xml, Encoding.Unicode);   // UTF-16 mit BOM, wie die Deklaration sagt
            // Ohne /F: eine bestehende Aufgabe gleichen Namens wird nicht still überschrieben.
            var (code, output) = Schtasks(new List<string> { "/Create", "/TN", path, "/XML", file });
            return code == 0
                ? new(true, 0, $"Aufgabe {path} angelegt ({spec.Trigger}, als {(spec.RunAs == "user" ? "angemeldeter Benutzer" : "SYSTEM")})", new { path })
                : new(false, code, $"schtasks: {output}");
        }
        finally
        {
            try { File.Delete(file); } catch { }
        }
    }

    private static (int Code, string Output) Schtasks(List<string> args)
    {
        var psi = new ProcessStartInfo("schtasks.exe")
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
        };
        foreach (var a in args) psi.ArgumentList.Add(a);
        try
        {
            using var p = Process.Start(psi);
            if (p is null) return (1, "schtasks.exe nicht startbar");
            var stdout = p.StandardOutput.ReadToEndAsync();
            var stderr = p.StandardError.ReadToEndAsync();
            if (!p.WaitForExit(60000)) { try { p.Kill(); } catch { } return (4, "Zeitgrenze erreicht"); }
            var text = (stderr.Result + " " + stdout.Result).Trim();
            return (p.ExitCode, text.Length > 500 ? text[..500] : text);
        }
        catch (Exception ex)
        {
            return (1, ex.Message);
        }
    }
}
