using System.Text.Json;
using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

// Review Paket B Nr. 13 (Auftrag w4 agent-b2): TASK_LIST prüft die Programme der SYSTEM-Aufgaben erneut.
// Hier nur die Auswahl, welche Aufgaben/Programme geprüft werden (die ACL-Prüfung selbst: ToolRulesTests).
public sealed class TaskWritableTests
{
    private static JsonElement J(string s) => JsonDocument.Parse(s).RootElement;

    [Fact]
    public void Only_system_tasks_with_absolute_exe()
    {
        var list = J("""
        [
          { "path": "\\EMHA\\Aufgaben\\", "name": "Sicherung", "user": "SYSTEM", "actions": [ { "execute": "\"C:\\Tools\\backup.exe\"", "arguments": "-x" } ] },
          { "path": "\\", "name": "Updater", "user": "S-1-5-18", "actions": [ { "execute": "%ProgramFiles%\\Hersteller\\upd.exe" } ] },
          { "path": "\\", "name": "AlsBenutzer", "user": "max", "actions": [ { "execute": "C:\\Tools\\x.exe" } ] },
          { "path": "\\", "name": "Skript", "user": "SYSTEM", "actions": [ { "execute": "powershell.exe", "arguments": "-File x.ps1" } ] },
          { "path": "\\", "name": "Com", "user": "SYSTEM", "actions": [ { "classId": "{123}" } ] },
          { "path": "\\", "name": "Batch", "user": "SYSTEM", "actions": [ { "execute": "C:\\Tools\\run.cmd" } ] },
          { "path": "\\", "name": "Zweite", "user": "NT AUTHORITY\\SYSTEM", "actions": [ { "execute": "" }, { "execute": "D:\\a\\b.EXE" } ] }
        ]
        """);
        var map = TaskXml.SystemExecutables(list, s => s.Replace("%ProgramFiles%", @"C:\Program Files"));
        Assert.Equal(3, map.Count);
        Assert.Equal(@"C:\Tools\backup.exe", map[@"\EMHA\Aufgaben\Sicherung"]);
        Assert.Equal(@"C:\Program Files\Hersteller\upd.exe", map[@"\Updater"]);
        Assert.Equal(@"D:\a\b.EXE", map[@"\Zweite"]);
    }

    [Fact]
    public void Limit_and_garbage()
    {
        var many = "[" + string.Join(",", Enumerable.Range(0, 300).Select(i => $$"""{ "path": "\\", "name": "t{{i}}", "user": "SYSTEM", "actions": [ { "execute": "C:\\a\\{{i}}.exe" } ] }""")) + "]";
        Assert.Equal(200, TaskXml.SystemExecutables(J(many), s => s).Count);
        Assert.Empty(TaskXml.SystemExecutables(J("{}"), s => s));
        Assert.Empty(TaskXml.SystemExecutables(J("""[ 1, { "user": "SYSTEM" } ]"""), s => s));
    }
}
