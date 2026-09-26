using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace Emha.Collector.Tools;

// Software (Masterplan Kap. 21, 95): installierte Programme anzeigen und über WinGet installieren,
// aktualisieren, entfernen (Stufe 2 des Drittanbieter-Patchings; Stufe 1 ist der Katalog in doku,
// der festlegt, WELCHE Pakete ein Techniker mit einem Klick verteilen kann).
//
// WinGet als SYSTEM: winget.exe liegt im Paket "Microsoft.DesktopAppInstaller" unter
// C:\Program Files\WindowsApps und ist für SYSTEM nicht im Pfad. Der Agent sucht die neueste Version
// dort. Ohne WinGet (Server 2016/2019, LTSC) gibt es nur die Liste der installierten Programme.
[SupportedOSPlatform("windows")]
internal static class SoftwareTools
{
    private static readonly Regex PackageId = new(@"^[A-Za-z0-9][A-Za-z0-9.+_-]{1,120}$", RegexOptions.Compiled);

    public static CommandRunner.Outcome ListInstalled()
    {
        var items = new Dictionary<string, Dictionary<string, object?>>(StringComparer.OrdinalIgnoreCase);
        foreach (var (view, arch) in new[] { (RegistryView.Registry64, "x64"), (RegistryView.Registry32, "x86") })
        {
            using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view);
            using var root = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall");
            if (root is null) continue;
            foreach (var sub in root.GetSubKeyNames())
            {
                using var k = root.OpenSubKey(sub);
                var name = k?.GetValue("DisplayName") as string;
                if (string.IsNullOrWhiteSpace(name)) continue;
                // Systemkomponenten und Updates, die Windows selbst ausblendet, auch hier ausblenden.
                if (k!.GetValue("SystemComponent") is int sc && sc == 1) continue;
                if (k.GetValue("ParentKeyName") is string) continue;
                var version = k.GetValue("DisplayVersion") as string ?? "";
                var key = $"{name}|{version}";
                if (items.ContainsKey(key)) continue;
                items[key] = new()
                {
                    ["name"] = name.Trim('\0', ' '),
                    ["version"] = version,
                    ["publisher"] = k.GetValue("Publisher") as string ?? "",
                    ["installDate"] = k.GetValue("InstallDate") as string ?? "",
                    ["arch"] = arch,
                    ["sizeMb"] = k.GetValue("EstimatedSize") is int kb ? Math.Round(kb / 1024.0, 1) : null,
                };
            }
        }
        var list = items.Values.OrderBy(i => (string?)i["name"], StringComparer.OrdinalIgnoreCase).ToList();
        var winget = FindWinget();
        return new(true, 0, $"{list.Count} Programme{(winget is null ? ", WinGet nicht verfügbar" : "")}",
            new { software = list, winget = winget is not null });
    }

    // Verfügbare Aktualisierungen laut WinGet (Tabelle aus "winget upgrade" gelesen).
    public static CommandRunner.Outcome ListUpgrades(CancellationToken ct)
    {
        var winget = FindWinget();
        if (winget is null) return new(false, 2, "WinGet ist auf diesem Gerät nicht verfügbar");
        var (code, output) = Run(winget, new[] { "upgrade", "--include-unknown", "--accept-source-agreements", "--disable-interactivity" }, TimeSpan.FromMinutes(5), ct);
        var rows = ParseTable(output);
        return new(true, 0, $"{rows.Count} Aktualisierungen verfügbar", new { upgrades = rows, exitCode = code });
    }

    public static CommandRunner.Outcome Winget(string action, string id, string version, CancellationToken ct)
    {
        var winget = FindWinget();
        if (winget is null) return new(false, 2, "WinGet ist auf diesem Gerät nicht verfügbar");
        if (!(action == "upgrade" && id == "--all") && !PackageId.IsMatch(id)) return new(false, 2, "Ungültige Paket-ID");
        var args = new List<string> { action };
        if (id == "--all") args.Add("--all");
        else { args.Add("--id"); args.Add(id); args.Add("--exact"); }
        // Nur die Community-Quelle: dieselbe ID gibt es sonst mitunter auch im msstore, und WinGet
        // bricht mit "mehrere Pakete gefunden" ab. Aktualisieren und Entfernen gehen vom Installierten
        // aus (auch Store-Apps aus der Aktualisierungsliste) — dort ohne Quelle.
        if (action == "install") { args.Add("--source"); args.Add("winget"); }
        if (version.Length > 0 && action == "install")
        {
            if (!char.IsLetterOrDigit(version[0])) return new(false, 2, "Ungültige Version");
            args.Add("--version"); args.Add(version);
        }
        args.AddRange(new[] { "--silent", "--accept-source-agreements", "--disable-interactivity" });
        if (action != "uninstall") args.Add("--accept-package-agreements");
        if (action == "install") { args.Add("--scope"); args.Add("machine"); }
        var (code, output) = Run(winget, args, TimeSpan.FromMinutes(30), ct);
        // WinGet-Erfolgscodes: 0; "bereits installiert"/"keine Aktualisierung" sind auch kein Fehler.
        var ok = code == 0 || code == -1978335189 /* 0x8A15002B: keine anwendbare Aktualisierung */ || code == -1978335135 /* 0x8A150061: bereits installiert */;
        // Installiert, aber erst nach einem Neustart vollständig: 0x8A150109 (winget) bzw. 3010
        // (Windows Installer, ERROR_SUCCESS_REBOOT_REQUIRED). Kein Fehlschlag.
        var reboot = code == unchecked((int)0x8A150109) || code == 3010;
        var tail = Clean(output);
        var head = reboot ? "Erledigt — ein Neustart ist nötig, um abzuschließen.\n" : ok ? "" : $"WinGet Exitcode 0x{unchecked((uint)code):X8}\n";
        return new(ok || reboot, code, head + (tail.Length > 6000 ? "…" + tail[^6000..] : tail));
    }

    private static string? FindWinget()
    {
        try
        {
            var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "WindowsApps");
            var dirs = Directory.GetDirectories(root, "Microsoft.DesktopAppInstaller_*_x64__8wekyb3d8bbwe");
            // Nach Version sortieren, nicht als Text: sonst läge 1.9.x vor 1.22.x, und liegen alte
            // Pakete noch herum, nähme der Agent die älteste winget.exe (Review 2026-09-23).
            static Version VersionOf(string dir)
            {
                var part = Path.GetFileName(dir).Split('_');
                return part.Length > 1 && Version.TryParse(part[1], out var v) ? v : new Version(0, 0);
            }
            return dirs.OrderByDescending(VersionOf)
                .Select(d => Path.Combine(d, "winget.exe")).FirstOrDefault(File.Exists);
        }
        catch
        {
            return null;
        }
    }

    private static (int, string) Run(string exe, IEnumerable<string> args, TimeSpan limit, CancellationToken ct)
    {
        var psi = new ProcessStartInfo(exe)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
        };
        foreach (var a in args) psi.ArgumentList.Add(a);
        using var p = Process.Start(psi)!;
        ProcessJobs.Track(p);   // 2.7: Abbruch erreicht auch die Installer, die winget startet
        var o = p.StandardOutput.ReadToEndAsync();
        var e = p.StandardError.ReadToEndAsync();
        var deadline = DateTime.UtcNow + limit;
        while (!p.WaitForExit(500))
        {
            if (DateTime.UtcNow > deadline || ct.IsCancellationRequested) { try { p.Kill(true); } catch { } return (-1, "Zeitgrenze erreicht"); }
        }
        return (p.ExitCode, o.GetAwaiter().GetResult() + e.GetAwaiter().GetResult());
    }

    // WinGet schreibt Fortschrittsbalken und Drehzeichen mit \r und Steuerzeichen — für das Protokoll
    // nur die letzten Zeilenstände behalten.
    private static string Clean(string s)
    {
        var lines = s.Replace("\r\n", "\n").Split('\n').Select(l => l.Contains('\r') ? l[(l.LastIndexOf('\r') + 1)..] : l)
            .Select(l => Regex.Replace(l, @"[\u0000-\u0008\u000B-\u001F]", "").TrimEnd())
            // Drehzeichen (eine Zeile aus -, \, |, /) und Fortschrittsbalken fallen weg; die
            // Trennlinie der Tabelle (viele "-") muss bleiben — ParseTable sucht genau sie.
            .Where(l => l.Length > 0 && !Regex.IsMatch(l, @"^\s*[-\\|/]\s*$") && !l.Contains('█') && !l.Contains('▒'));
        return string.Join("\n", lines);
    }

    // Die Tabelle von "winget upgrade": Kopfzeile, Trennlinie aus "-", dann Zeilen mit festen Spalten.
    internal static List<Dictionary<string, string>> ParseTable(string output)
    {
        var lines = Clean(output).Split('\n');
        var sep = Array.FindIndex(lines, l => Regex.IsMatch(l, @"^-{10,}$"));
        var rows = new List<Dictionary<string, string>>();
        if (sep < 1) return rows;
        var header = lines[sep - 1];
        // Spaltenanfänge aus der Kopfzeile (Name, Id/ID, Version, Available/Verfügbar, Source/Quelle).
        var starts = Regex.Matches(header, @"\S+(?:\s\S+)*").Select(m => m.Index).ToList();
        if (starts.Count < 4) return rows;
        foreach (var line in lines.Skip(sep + 1))
        {
            if (line.Length < starts[3] || Regex.IsMatch(line, @"^\d+ (upgrades|Aktualisierung)")) continue;
            string Col(int i) => line.Length > starts[i] ? line[starts[i]..(i + 1 < starts.Count ? Math.Min(line.Length, starts[i + 1]) : line.Length)].Trim() : "";
            var id = Col(1);
            // Eine zweite Tabelle (angeheftete Pakete, "require explicit targeting") bringt ihre
            // eigene Kopfzeile mit — die ist kein Paket.
            if (!PackageId.IsMatch(id) || id.Equals(header[starts[1]..Math.Min(header.Length, starts[2])].Trim(), StringComparison.OrdinalIgnoreCase)) continue;
            rows.Add(new() { ["name"] = Col(0), ["id"] = id, ["version"] = Col(2), ["available"] = Col(3) });
        }
        return rows;
    }
}
