using System.Text.Json;
using System.Xml.Linq;
using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

// Agent 2.9, Paket B: Regeln der neuen Werkzeuge (runAs, Programmstart, Aufgabenplanung, Registry-Suche).
public sealed class ToolRulesTests
{
    private static readonly string[] Roots = { @"C:\Program Files", @"C:\Program Files (x86)", @"C:\Windows" };

    [Theory]
    [InlineData(null, "System")]
    [InlineData("", "System")]
    [InlineData("system", "System")]
    [InlineData("user", "User")]
    [InlineData("User", "Invalid")]
    [InlineData("admin", "Invalid")]
    public void RunAs_unknown_values_are_errors_not_system(string? value, string expected) =>
        Assert.Equal(expected, ToolRules.ParseRunAs(value).ToString());

    [Theory]
    [InlineData(@"C:\Program Files\7-Zip\7zFM.exe")]
    [InlineData(@"c:\program files (x86)\Foo\bar.EXE")]
    [InlineData(@"C:\Windows\System32\notepad.exe")]
    public void Exe_under_program_files_or_windows_is_allowed(string path) => Assert.Equal("", ToolRules.ExeAllowed(path, Roots));

    [Theory]
    [InlineData(@"C:\Users\Max\Downloads\tool.exe")]                    // außerhalb
    [InlineData(@"C:\Program Files\..\Users\x.exe")]                    // ..
    [InlineData(@"C:\Program Files\.\x.exe")]                           // .
    [InlineData(@"C:\Program FilesX\x.exe")]                            // Präfix ohne Trenner
    [InlineData(@"C:\Windows\System32\cmd.bat")]                        // keine .exe
    [InlineData(@"C:\Windows\notepad.exe:evil.exe")]                    // Datenstrom
    [InlineData(@"\\server\share\x.exe")]                               // UNC
    [InlineData(@"\\?\C:\Windows\x.exe")]                               // Gerätepfad
    [InlineData(@"C:\PROGRA~1\x.exe")]                                  // Kurzname
    [InlineData(@"C:/Windows/notepad.exe")]                             // Schrägstrich
    [InlineData(@"C:\Windows\System32\notepad.exe ")]                   // endet mit Leerzeichen (getrimmt → .exe? nein: Teil endet nicht)
    [InlineData(@"C:\Windows\\notepad.exe")]                            // leerer Bestandteil
    [InlineData("")]
    public void Exe_outside_or_ambiguous_is_refused(string path)
    {
        // Das Leerzeichen am Ende wird abgeschnitten — dann ist der Pfad gültig; alle anderen nicht.
        if (path.EndsWith(' ')) { Assert.Equal("", ToolRules.ExeAllowed(path, Roots)); return; }
        Assert.NotEqual("", ToolRules.ExeAllowed(path, Roots));
    }

    [Theory]
    [InlineData("a", "a")]
    [InlineData("", "\"\"")]
    [InlineData("a b", "\"a b\"")]
    [InlineData("a\"b", "\"a\\\"b\"")]
    [InlineData(@"C:\Pfad mit Leer\", "\"C:\\Pfad mit Leer\\\\\"")]
    [InlineData(@"x\\""y", "\"x\\\\\\\\\\\"y\"")]
    public void QuoteArgument_follows_CommandLineToArgvW(string arg, string expected) =>
        Assert.Equal(expected, ToolRules.QuoteArgument(arg));

    [Fact]
    public void CommandLine_quotes_each_part() =>
        Assert.Equal(@"C:\Windows\System32\cmd.exe /d /c ""C:\Win dows\a.cmd""",
            ToolRules.CommandLine(@"C:\Windows\System32\cmd.exe", new[] { "/d", "/c", @"C:\Win dows\a.cmd" }));

    [Theory]
    [InlineData(@"\Kunde\Backup", "run", "")]
    [InlineData(@"\Microsoft\Windows\Defrag\ScheduledDefrag", "enable", "")]
    [InlineData(@"\Microsoft\Windows\Defrag\ScheduledDefrag", "run", "")]
    [InlineData(@"\Microsoft\Windows\Defrag\ScheduledDefrag", "delete", "x")]
    [InlineData(@"\EMHA\Collector Inventar", "run", "x")]
    [InlineData(@"\EMHA\Collector Messwerte", "enable", "x")]
    [InlineData(@"\EmhaAgentUninstall", "delete", "x")]
    [InlineData(@"\EMHA\Aufgaben\Neustart", "delete", "")]
    [InlineData(@"Kunde\Backup", "run", "x")]
    [InlineData(@"\Kunde\", "run", "x")]
    [InlineData(@"\Kunde\\Backup", "run", "x")]
    [InlineData(@"\Kunde\Ba*", "run", "x")]
    // Review Nr. 4: relative Bestandteile, ganz \EMHA\ außer \EMHA\Aufgaben\ geschützt
    [InlineData(@"\EMHA\Aufgaben\..\Collector Messwerte", "delete", "x")]
    [InlineData(@"\EMHA\Aufgaben\.\X", "run", "x")]
    [InlineData(@"\Kunde\Backup.", "run", "x")]
    [InlineData(@"\Kunde \Backup", "run", "x")]
    [InlineData(@" \Kunde\Backup", "run", "x")]
    [InlineData(@"\EMHA\Irgendwas Neues", "disable", "x")]
    [InlineData(@"\EMHA\Aufgaben", "run", "x")]
    [InlineData(@"\EMHA\Aufgaben\Wartung\Neustart", "disable", "")]
    // Review Nr. 3: Schutz-Aufgaben von Windows nicht aus- oder abschalten, ausführen und einschalten ja
    [InlineData(@"\Microsoft\Windows\Windows Defender\Windows Defender Scheduled Scan", "disable", "x")]
    [InlineData(@"\Microsoft\Windows\Windows Defender\Windows Defender Scheduled Scan", "enable", "")]
    [InlineData(@"\Microsoft\Windows\Windows Defender\Windows Defender Scheduled Scan", "run", "")]
    [InlineData(@"\Microsoft\Windows\UpdateOrchestrator\Schedule Scan", "disable", "x")]
    [InlineData(@"\Microsoft\Windows\Backup\ConfigNotification", "delete", "x")]
    [InlineData(@"\Microsoft\Windows\Defrag\ScheduledDefrag", "disable", "")]
    public void TaskChangeAllowed(string path, string action, string expectRefusal)
    {
        var why = ToolRules.TaskChangeAllowed(path, action);
        if (expectRefusal.Length == 0) Assert.Equal("", why); else Assert.NotEqual("", why);
    }

    [Fact]
    public void TaskCreatePath_is_always_below_EMHA_Aufgaben()
    {
        Assert.Equal(@"\EMHA\Aufgaben\Neustart", ToolRules.TaskCreatePath("Neustart", ""));
        Assert.Equal(@"\EMHA\Aufgaben\Wartung\Neustart nachts", ToolRules.TaskCreatePath("Neustart nachts", "Wartung"));
        Assert.Null(ToolRules.TaskCreatePath(@"..\Microsoft\x", ""));
        Assert.Null(ToolRules.TaskCreatePath("x", @"..\.."));
        Assert.Null(ToolRules.TaskCreatePath("x", @"a\b"));
        Assert.Null(ToolRules.TaskCreatePath("", ""));
        Assert.Null(ToolRules.TaskCreatePath(" x", ""));
        // Review Nr. 15: wie TASK_NAME_RE im Server — kein Punkt am Ende, Anfang Buchstabe/Ziffer.
        Assert.Null(ToolRules.TaskCreatePath("x.", ""));
        Assert.Null(ToolRules.TaskCreatePath("...", ""));
        Assert.Null(ToolRules.TaskCreatePath("x", "Wartung."));
        Assert.Null(ToolRules.TaskCreatePath("-x", ""));
        Assert.Equal(@"\EMHA\Aufgaben\v1.2 Lauf", ToolRules.TaskCreatePath("v1.2 Lauf", ""));
        Assert.False(ToolRules.IsAgentTask(ToolRules.TaskCreatePath("Collector Inventar", "")!), "angelegte Aufgaben sind nie Aufgaben des Agenten");
    }

    [Fact]
    public void RegistryMatch_is_case_insensitive_plain_text()
    {
        Assert.True(ToolRules.RegistryMatch("SOFTWARE\\Mozilla", "mozilla"));
        Assert.False(ToolRules.RegistryMatch("abc", ".*"));
        Assert.False(ToolRules.RegistryMatch(null, "a"));
        Assert.False(ToolRules.RegistryMatch("a", ""));
    }

    // Review Nr. 1 — dieselben Fälle wie doku/agent29-paket-b.test.js (registryAccess).
    [Theory]
    [InlineData("HKLM", "SAM", "Blocked")]
    [InlineData("HKLM", @"sam\SAM\Domains", "Blocked")]
    [InlineData("HKLM", @"SECURITY\Policy\Secrets", "Blocked")]
    [InlineData("HKLM", @"\SAM\", "Blocked")]
    [InlineData("HKLM", " SAM ", "Blocked")]
    [InlineData("HKLM", @"SYSTEM\CurrentControlSet\Control\Lsa\JD", "Blocked")]
    [InlineData("HKLM", @"SYSTEM\ControlSet001\Control\Lsa\Skew1", "Blocked")]
    [InlineData("HKLM", @"SYSTEM\CurrentControlSet\Control\Lsa\GBG", "Blocked")]
    [InlineData("HKLM", @"SYSTEM\CurrentControlSet\Control\Lsa\Data", "Blocked")]
    [InlineData("HKLM", @"SYSTEM\CurrentControlSet\Control\Lsa\Kerberos", "Allowed")]
    [InlineData("HKLM", @"SYSTEM\CurrentControlSet\Control\Lsa", "Ancestor")]
    [InlineData("HKLM", "SYSTEM", "Ancestor")]
    [InlineData("HKLM", "", "Ancestor")]
    [InlineData("HKLM", "SOFTWARE", "Ancestor")]
    [InlineData("HKLM", @"SOFTWARE\EMHA\Collector", "Blocked")]
    [InlineData("HKLM", @"SOFTWARE\Mozilla", "Allowed")]
    [InlineData("HKLM", @"SYSTEM\CurrentControlSet\Services", "Allowed")]
    [InlineData("HKLM", @"SYSTEM\Setup", "Allowed")]
    [InlineData("HKU", "", "Ancestor")]
    [InlineData("HKU", @"S-1-5-21-1-2-3-1001\Software\SimonTatham", "Blocked")]
    [InlineData("HKU", "S-1-12-1-5-6", "Blocked")]
    [InlineData("HKU", "S-1-5-21-1-2-3-1001_Classes", "Blocked")]
    [InlineData("HKU", @".DEFAULT\Software", "Allowed")]
    [InlineData("HKU", "S-1-5-18", "Allowed")]
    [InlineData("HKCU", "Software", "Allowed")]
    [InlineData("HKCR", "", "Allowed")]
    public void RegistryAccess_blocklist(string hive, string path, string expected) =>
        Assert.Equal(expected, ToolRules.RegistryAccess(hive, path).ToString());

    // Review Nr. 2 — Positivliste: nur SYSTEM, Administratoren, TrustedInstaller dürfen schreiben und besitzen.
    private const string TI = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";

    [Fact]
    public void UntrustedWriter_typical_program_files_acl_is_trusted()
    {
        var aces = new[]
        {
            new ToolRules.Ace(TI, 0x1F01FF, true, false),
            new ToolRules.Ace("S-1-5-18", 0x1301BF, true, false),
            new ToolRules.Ace("S-1-5-32-544", 0x1301BF, true, false),
            new ToolRules.Ace("S-1-5-32-545", 0x1200A9, true, false),          // Benutzer: lesen/ausführen
            new ToolRules.Ace("S-1-15-2-1", 0x1200A9, true, false),            // ALL APPLICATION PACKAGES
            new ToolRules.Ace("S-1-3-0", 0x10000000, true, true),             // CREATOR OWNER, nur vererbt
        };
        Assert.Equal("", ToolRules.UntrustedWriter(aces, TI));
        Assert.Equal("", ToolRules.UntrustedWriter(aces, "S-1-5-32-544"));
    }

    [Theory]
    [InlineData("S-1-5-21-1-2-3-513", 0x1301BF)]       // Domänen-Benutzer: Ändern
    [InlineData("S-1-5-21-1-2-3-1001", 0x2)]           // ein bestimmter Benutzer: Datei schreiben
    [InlineData("S-1-1-0", 0x40000)]                  // Jeder: Rechte ändern
    [InlineData("S-1-5-11", 0x80000)]                 // Authentifizierte: Besitz übernehmen
    [InlineData("S-1-5-32-545", 0x40)]                // Benutzer: Unterobjekte löschen
    [InlineData("S-1-5-4", 0x40000000)]               // INTERAKTIV: GENERIC_WRITE
    public void UntrustedWriter_flags_any_other_writer(string sid, long rights)
    {
        var aces = new[] { new ToolRules.Ace("S-1-5-18", 0x1F01FF, true, false), new ToolRules.Ace(sid, rights, true, false) };
        Assert.Equal(sid, ToolRules.UntrustedWriter(aces, "S-1-5-18"));
    }

    [Fact]
    public void UntrustedWriter_checks_owner_and_ignores_deny_and_inherit_only()
    {
        var aces = new[]
        {
            new ToolRules.Ace("S-1-5-21-1-2-3-1001", 0x1F01FF, false, false),   // Verweigern zählt nicht als Schreibrecht
            new ToolRules.Ace("S-1-5-21-1-2-3-1001", 0x1F01FF, true, true),     // gilt nur für Unterobjekte
        };
        Assert.Equal("", ToolRules.UntrustedWriter(aces, "S-1-5-18"));
        Assert.StartsWith("Besitzer", ToolRules.UntrustedWriter(aces, "S-1-5-21-1-2-3-1001"));
        Assert.StartsWith("Besitzer", ToolRules.UntrustedWriter(aces, null));
    }

    // Review Nr. 6: Konsole vor allem; sonst nur eine eindeutige Sitzung.
    [Fact]
    public void PickSession_prefers_console_and_refuses_ambiguity()
    {
        Assert.Equal(-1, ToolRules.PickSession(Array.Empty<int>(), 1));
        Assert.Equal(1, ToolRules.PickSession(new[] { 3, 1 }, 1));
        Assert.Equal(0, ToolRules.PickSession(new[] { 3 }, 1));
        Assert.Equal(-2, ToolRules.PickSession(new[] { 3, 4 }, 1));
    }

    // Nutzervorgabe: die Deinstallation entfernt die per TASK_CREATE angelegten Aufgaben.
    [Fact]
    public void RemoveCreatedTasksScript_clears_only_the_create_root()
    {
        var s = ToolRules.RemoveCreatedTasksScript();
        Assert.Contains(@"$s.GetFolder('\EMHA\Aufgaben')", s);
        Assert.Contains(@"$s.GetFolder('\EMHA').DeleteFolder('Aufgaben', 0)", s);
        Assert.Contains("DeleteTask($t.Name, 0)", s);
        Assert.Contains("GetTasks(1)", s);   // auch versteckte
        Assert.DoesNotContain("GetFolder('\\')", s);
    }
}

public sealed class TaskXmlTests
{
    private static readonly XNamespace Ns = "http://schemas.microsoft.com/windows/2004/02/mit/task";
    private static readonly DateTime Today = new(2026, 12, 8);

    private static XElement Parse(string xml) => XElement.Parse(xml[xml.IndexOf("<Task", StringComparison.Ordinal)..]);

    [Fact]
    public void Daily_as_system_with_escaped_arguments()
    {
        var (xml, err) = TaskXml.Build(new("daily", "03:30", "", "", @"C:\Windows\System32\cmd.exe", "/c echo <a & b>", "system", false), Today, "Fernwartung");
        Assert.Equal("", err);
        Assert.StartsWith("<?xml version=\"1.0\" encoding=\"UTF-16\"?>", xml);
        var t = Parse(xml!);
        Assert.Equal("2026-12-08T03:30:00", t.Descendants(Ns + "StartBoundary").Single().Value);
        Assert.Equal("1", t.Descendants(Ns + "DaysInterval").Single().Value);
        Assert.Equal("S-1-5-18", t.Descendants(Ns + "UserId").Single().Value);
        Assert.Equal("HighestAvailable", t.Descendants(Ns + "RunLevel").Single().Value);
        Assert.Equal("/c echo <a & b>", t.Descendants(Ns + "Arguments").Single().Value);
        Assert.Contains("&lt;a &amp; b&gt;", xml);
    }

    [Fact]
    public void Weekly_logon_once_and_user_principal()
    {
        var w = Parse(TaskXml.Build(new("weekly", "08:00", "", "WED", @"C:\x.exe", "", "user", false), Today, "a").Xml!);
        Assert.NotNull(w.Descendants(Ns + "Wednesday").SingleOrDefault());
        Assert.Equal("S-1-5-32-545", w.Descendants(Ns + "GroupId").Single().Value);
        Assert.Equal("LeastPrivilege", w.Descendants(Ns + "RunLevel").Single().Value);
        Assert.Empty(w.Descendants(Ns + "Arguments"));

        var hi = Parse(TaskXml.Build(new("logon", "", "", "", @"C:\x.exe", "", "user", true), Today, "a").Xml!);
        Assert.NotNull(hi.Descendants(Ns + "LogonTrigger").SingleOrDefault());
        Assert.Equal("HighestAvailable", hi.Descendants(Ns + "RunLevel").Single().Value);

        var once = Parse(TaskXml.Build(new("once", "23:59", "2026-12-24", "", @"C:\x.exe", "", "system", false), Today, "a").Xml!);
        Assert.Equal("2026-12-24T23:59:00", once.Descendants(Ns + "TimeTrigger").Single().Element(Ns + "StartBoundary")!.Value);

        var boot = Parse(TaskXml.Build(new("startup", "", "", "", @"C:\x.exe", "", "system", false), Today, "a").Xml!);
        Assert.NotNull(boot.Descendants(Ns + "BootTrigger").SingleOrDefault());
    }

    [Theory]
    [InlineData("daily", "", "", "", "system")]          // Uhrzeit fehlt
    [InlineData("daily", "24:00", "", "", "system")]     // ungültige Uhrzeit
    [InlineData("weekly", "08:00", "", "XYZ", "system")] // Wochentag
    [InlineData("once", "08:00", "24.12.2026", "", "system")] // Datumsformat
    [InlineData("startup", "", "", "", "user")]          // beim Start ist niemand angemeldet
    [InlineData("hourly", "", "", "", "system")]         // unbekannter Auslöser
    [InlineData("daily", "08:00", "", "", "admin")]      // runAs
    public void Invalid_specs_are_refused(string trigger, string time, string date, string day, string runAs)
    {
        var (xml, err) = TaskXml.Build(new(trigger, time, date, day, @"C:\x.exe", "", runAs, false), Today, "a");
        Assert.Null(xml);
        Assert.NotEqual("", err);
    }

    [Fact]
    public void Parse_task_list_from_powershell_json()
    {
        var json = JsonDocument.Parse("""
        [
          {"path":"\\Kunde\\","name":"Backup","state":"Ready","author":"x","user":"S-1-5-18","group":"","runLevel":"Highest",
           "actions":[{"execute":"C:\\Tools\\backup.exe","arguments":"/full","classId":""}],
           "triggers":[{"kind":"MSFT_TaskDailyTrigger","start":"2026-01-01T02:00:00","enabled":true,"daysInterval":1,"daysOfWeek":null,"userId":"","repetition":""}],
           "lastRun":"2026-12-07T01:00:05.0000000Z","nextRun":"2026-12-08T01:00:00.0000000Z","lastResult":0},
          {"path":"\\EMHA\\","name":"Collector Inventar","state":"Disabled","user":"","group":"S-1-5-32-545","runLevel":"Limited",
           "actions":[],"triggers":[{"kind":"MSFT_TaskWeeklyTrigger","start":"2026-01-01T08:15:00","enabled":false,"daysOfWeek":10,"repetition":"PT15M"}],
           "lastRun":"1999-11-30T00:00:00Z","nextRun":null,"lastResult":267011},
          {"path":"\\","name":"Logon","state":4,"user":"DOM\\max","actions":[],"triggers":[{"kind":"MSFT_TaskLogonTrigger"},{"kind":"MSFT_TaskBootTrigger"}],"lastResult":2147942402},
          {"path":"\\x\\","name":""}
        ]
        """).RootElement;
        var list = TaskXml.Parse(json);
        Assert.Equal(3, list.Count);
        var backup = list.Single(t => t.Name == "Backup");
        Assert.Equal(@"\Kunde\Backup", backup.Path);
        Assert.Equal("bereit", backup.State);
        Assert.Equal("SYSTEM", backup.RunAs);
        Assert.True(backup.Highest);
        Assert.Equal("täglich um 02:00", backup.Trigger);
        Assert.Equal(@"C:\Tools\backup.exe /full", backup.Action);
        Assert.Equal("2026-12-07T01:00:05Z", backup.LastRun);
        Assert.Equal("erfolgreich", backup.ResultText);
        Assert.False(backup.Protected);

        var own = list.Single(t => t.Name == "Collector Inventar");
        Assert.True(own.Protected);
        Assert.Equal("ausgeschaltet", own.State);
        Assert.Equal("Gruppe Benutzer", own.RunAs);
        Assert.Null(own.LastRun);                      // 1999 = nie
        Assert.Equal("noch nie gelaufen", own.ResultText);
        Assert.Equal("wöchentlich (Mo, Mi) um 08:15, wiederholt alle 15 min (aus)", own.Trigger);

        var logon = list.Single(t => t.Name == "Logon");
        Assert.Equal(@"\Logon", logon.Path);
        Assert.Equal("läuft", logon.State);
        Assert.Equal("bei Anmeldung; beim Systemstart", logon.Trigger);
        Assert.Equal("Fehler 0x80070002", logon.ResultText);
    }
}
