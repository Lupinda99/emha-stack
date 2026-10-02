using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

public sealed class CanaryTests
{
    private static readonly DateTime T0 = new(2026, 10, 2, 10, 0, 0, DateTimeKind.Utc);
    private static JsonElement J(string json) => JsonDocument.Parse(json).RootElement.Clone();

    [Fact]
    public void Config_defaults_to_off_and_rejects_bad_values()
    {
        Assert.Equal(CanaryConfig.Off, CanaryConfig.Parse(default));
        Assert.False(CanaryConfig.Parse(J("{}")).Enabled);
        Assert.False(CanaryConfig.Parse(J("{\"enabled\":\"true\"}")).Enabled);   // nur echtes true

        var c = CanaryConfig.Parse(J("""
            {"enabled":true,"action":"isolate","count":4,"isolateDelaySeconds":120,"deadmanHours":12,
             "paths":["D:\\Daten\\Buchhaltung","%PUBLIC%\\Documents","\\\\server\\freigabe","C:\\..\\Windows","C:\\a*","relativ","C:\\Daten\\Buchhaltung\\"],
             "allowHosts":["rmm.example.test","10.0.0.5","evil host","rmm.example.test"]}
            """));
        Assert.True(c.Enabled);
        Assert.True(c.Isolate);
        Assert.Equal(4, c.Count);
        Assert.Equal(120, c.IsolateDelaySeconds);
        Assert.Equal(12, c.DeadmanHours);
        Assert.Equal(new[] { "D:\\Daten\\Buchhaltung", "%PUBLIC%\\Documents", "C:\\Daten\\Buchhaltung" }, c.Paths);
        Assert.Equal(new[] { "rmm.example.test", "10.0.0.5" }, c.AllowHosts);

        var odd = CanaryConfig.Parse(J("{\"enabled\":true,\"action\":\"format c:\",\"count\":99,\"isolateDelaySeconds\":-5,\"deadmanHours\":1000}"));
        Assert.Equal("alert", odd.Action);
        Assert.False(odd.Isolate);
        Assert.Equal(3, odd.Count);
        Assert.Equal(0, odd.IsolateDelaySeconds);
        Assert.Equal(24, odd.DeadmanHours);
    }

    [Fact]
    public void Files_are_valid_documents_with_plausible_names()
    {
        var rnd = new Random(7);
        foreach (var t in CanaryFiles.Templates)
        {
            var bytes = CanaryFiles.Content(t, rnd);
            Assert.True(bytes.Length > 200, t.Name);
            switch (t.Kind)
            {
                case "xlsx":
                case "docx":
                {
                    using var zip = new ZipArchive(new MemoryStream(bytes));
                    var names = zip.Entries.Select(e => e.FullName).ToList();
                    Assert.Contains("[Content_Types].xml", names);
                    Assert.Contains(t.Kind == "xlsx" ? "xl/worksheets/sheet1.xml" : "word/document.xml", names);
                    break;
                }
                case "csv":
                    Assert.StartsWith("Kundennummer;Firma;Ort", Encoding.UTF8.GetString(bytes).TrimStart('\uFEFF'));
                    break;
                default:
                    Assert.StartsWith("Notizen", Encoding.UTF8.GetString(bytes));
                    break;
            }
        }
        // Zufällig: zweimal erzeugt ist nie gleich
        var a = CanaryFiles.Content(CanaryFiles.Templates[0], new Random(1));
        var b = CanaryFiles.Content(CanaryFiles.Templates[0], new Random(2));
        Assert.NotEqual(CanaryFiles.Sha256Hex(a), CanaryFiles.Sha256Hex(b));
    }

    [Fact]
    public void Pick_never_takes_an_existing_name()
    {
        var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Zugangsdaten_alt.docx", "Backup_Kundenliste.csv" };
        for (var seed = 0; seed < 20; seed++)
        {
            var picked = CanaryFiles.Pick(3, new Random(seed), n => !taken.Contains(n));
            Assert.Equal(3, picked.Count);
            Assert.DoesNotContain(picked, t => taken.Contains(t.Name));
            Assert.Equal(3, picked.Select(t => t.Name).Distinct().Count());
        }
        Assert.Equal(4, CanaryFiles.Pick(6, new Random(1), n => !taken.Contains(n)).Count);
    }

    [Fact]
    public void State_roundtrip()
    {
        var s = new CanaryState { IsolatedUtc = T0 };
        s.Entries.Add(new CanaryState.Entry { Path = "C:\\Users\\Public\\Documents\\Zugangsdaten_alt.docx", Sha256 = new string('a', 64), CreatedUtc = T0.AddDays(-1) });
        s.Entries.Add(new CanaryState.Entry { Path = "C:\\Users\\max\\Documents\\!Archiv_Rechnungen_2023.xlsx", Sha256 = new string('b', 64), CreatedUtc = T0, TriggeredUtc = T0.AddMinutes(3) });
        var back = CanaryState.Parse(s.Serialize());
        Assert.Equal(T0, back.IsolatedUtc);
        Assert.Equal(2, back.Entries.Count);
        Assert.Equal(T0.AddMinutes(3), back.Find("c:\\users\\max\\documents\\!archiv_rechnungen_2023.xlsx")!.TriggeredUtc);
        Assert.Null(back.Entries[0].TriggeredUtc);

        Assert.Empty(CanaryState.Parse("kaputt").Entries);
        Assert.Empty(CanaryState.Parse("{\"files\":[{\"path\":\"x\",\"sha256\":\"zu kurz\"}]}").Entries);
    }

    [Fact]
    public void Hash_comparison_decides()
    {
        var h = new string('c', 64);
        Assert.Equal(CanaryEvent.None, CanaryCheck.Evaluate(true, false, h.ToUpperInvariant(), h));
        Assert.Equal(CanaryEvent.Modified, CanaryCheck.Evaluate(true, false, new string('d', 64), h));
        Assert.Equal(CanaryEvent.Modified, CanaryCheck.Evaluate(true, true, null, h));      // dauerhaft gesperrt
        Assert.Equal(CanaryEvent.Deleted, CanaryCheck.Evaluate(false, false, null, h));
        var e = new CanaryState.Entry { TriggeredUtc = T0 };
        Assert.False(CanaryCheck.NeedsRearm(e, T0.AddMinutes(59)));
        Assert.True(CanaryCheck.NeedsRearm(e, T0.AddHours(1)));
        Assert.False(CanaryCheck.NeedsRearm(new CanaryState.Entry(), T0));
    }

    [Fact]
    public void Own_writes_are_ignored_for_a_few_seconds()
    {
        var g = new OwnWriteGuard();
        const string p = "C:\\Users\\Public\\Documents\\Zugangsdaten_alt.docx";
        Assert.False(g.IsOwn(p, T0));
        g.Register(p, T0);
        Assert.True(g.IsOwn(p.ToUpperInvariant(), T0.AddSeconds(9)));
        Assert.False(g.IsOwn(p, T0.AddSeconds(11)));
        Assert.False(g.IsOwn("C:\\anderer.docx", T0));
    }

    [Fact]
    public void At_most_one_report_per_minute_further_hits_are_counted()
    {
        var d = new CanaryDebouncer();
        Assert.Equal(1, d.Hit(T0));                     // sofort melden
        Assert.Equal(0, d.Hit(T0.AddSeconds(5)));        // gezählt
        Assert.Equal(0, d.Hit(T0.AddSeconds(30)));
        Assert.Equal(2, d.Pending);
        Assert.Equal(0, d.TakeDue(T0.AddSeconds(59)));   // Minute noch nicht um
        Assert.Equal(2, d.TakeDue(T0.AddSeconds(60)));   // Nachmeldung mit 2 Treffern
        Assert.Equal(0, d.Hit(T0.AddSeconds(70)));       // neue Minute ab der Nachmeldung
        Assert.Equal(2, d.Hit(T0.AddSeconds(125)));      // Minute um: dieser + der zurückgehaltene
        Assert.Equal(0, d.TakeDue(T0.AddMinutes(10)));
    }

    [Fact]
    public void Isolation_needs_two_different_modified_canaries_within_ten_minutes()
    {
        var g = new CanaryIsolationGate();
        const string a = "C:\\Users\\max\\Documents\\!Archiv_Rechnungen_2023.xlsx";
        const string b = "C:\\Users\\max\\Documents\\Zugangsdaten_alt.docx";
        g.Record(CanaryEvent.Modified, a, T0);
        Assert.False(g.Ready(T0, 6));                                  // ein gespeicherter Köder: nur Alarm
        g.Record(CanaryEvent.Modified, a.ToUpperInvariant(), T0.AddSeconds(5));
        Assert.False(g.Ready(T0.AddSeconds(5), 6));                    // derselbe Köder zählt einmal
        g.Record(CanaryEvent.Deleted, b, T0.AddSeconds(6));
        Assert.False(g.Ready(T0.AddSeconds(6), 6));                    // Löschen zählt nie (Ordnerumzug, OneDrive)
        g.Record(CanaryEvent.Renamed, b, T0.AddSeconds(7));
        Assert.True(g.Ready(T0.AddSeconds(7), 6));                     // zweiter Köder umbenannt → isolieren
        Assert.False(g.Ready(T0.AddMinutes(11), 6));                   // außerhalb des Fensters

        var single = new CanaryIsolationGate();
        single.Record(CanaryEvent.Modified, a, T0);
        Assert.True(single.Ready(T0, 1));                              // nur ein Köder überhaupt: der genügt
    }

    [Fact]
    public void Report_body_works_for_old_and_new_servers()
    {
        var hit = new CanaryReport.Hit(CanaryEvent.Modified, "C:\\Users\\max\\Documents\\!Archiv_Rechnungen_2023.xlsx", "", T0, "evil.exe", 4711, "MUSTER\\max");
        var body = CanaryReport.Body(hit, 3, "isolate", "pending", 0);
        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;
        // Alter Server (Hilfe-Weg): user ≤ 100, text ≤ 500 — alles Wichtige im Text
        Assert.True(root.GetProperty("user").GetString()!.Length <= 100);
        var text = root.GetProperty("text").GetString()!;
        Assert.True(text.Length <= 500);
        Assert.Contains("KÖDERDATEI", text);
        Assert.Contains("evil.exe (PID 4711)", text);
        Assert.Contains("Treffer: 3", text);
        // Neuer Server: strukturierter Block
        Assert.Equal("canary", root.GetProperty("kind").GetString());
        var c = root.GetProperty("canary");
        Assert.Equal("modified", c.GetProperty("event").GetString());
        Assert.Equal(3, c.GetProperty("hits").GetInt32());
        Assert.Equal("pending", c.GetProperty("isolation").GetString());
        Assert.Equal(4711, c.GetProperty("pid").GetInt32());
        Assert.Equal("2026-10-02T10:00:00.000Z", c.GetProperty("at").GetString());

        var isolated = CanaryReport.Text(hit, 1, "isolate", "isolated", 0, "ERGEBNIS: Geraet isoliert");
        Assert.StartsWith("GERÄT ISOLIERT DURCH KÖDER", isolated);
        Assert.Contains("sobald ein zweiter Köder", CanaryReport.Text(hit, 1, "isolate", "waiting", 0));
        Assert.DoesNotContain("Treffer", CanaryReport.Text(hit, 0, "isolate", "aborted", 0));   // Zustandsmeldung
        var longPath = hit with { Path = "C:\\" + new string('x', 900) };
        Assert.True(CanaryReport.Text(longPath, 1, "alert", "", 0).Length <= 500);
    }
}

// Das eingebettete Isolier-Skript ist eine byte-identische Kopie der Bibliotheksfassung
// (doku/data/script-library/isolate-device.ps1): dieselben Regeln, dieselbe Rücknahme
// (unisolate-device) wie im Vorfall-Modus. Im Build-Container liegt nur agent/ — dann prüft der
// Test nur, dass die Kopie da ist.
public sealed class IsolationScriptTests
{
    [Fact]
    public void Embedded_copy_matches_the_library_script()
    {
        var copy = Path.Combine(AppContext.BaseDirectory, "resources", "isolate-device.ps1");
        Assert.True(File.Exists(copy), "Resources/isolate-device.ps1 fehlt");
        var bytes = File.ReadAllBytes(copy);
        Assert.Contains("emha-Isolierung", Encoding.UTF8.GetString(bytes));

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "doku", "data", "script-library", "isolate-device.ps1"))) dir = dir.Parent;
        if (dir is null) return;   // nur agent/ vorhanden (Build-Container)
        var library = File.ReadAllBytes(Path.Combine(dir.FullName, "doku", "data", "script-library", "isolate-device.ps1"));
        Assert.True(library.AsSpan().SequenceEqual(bytes),
            "Resources/isolate-device.ps1 weicht von doku/data/script-library/isolate-device.ps1 ab — Kopie aktualisieren (Agent-Release nötig)");
    }
}
