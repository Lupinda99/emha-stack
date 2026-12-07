using System.Globalization;
using System.Runtime.Versioning;
using System.Text.Json;
using Microsoft.Win32;

namespace Emha.Collector.Tools;

// Registry-Editor (Masterplan Kap. 82): direkt über die lokale Registry-API des Agenten — kein
// Remote-Registry-Dienst, keine offenen Ports. Immer die 64-Bit-Sicht.
//
// HKCU ist hier die Registry des Kontos, unter dem der Agent läuft (SYSTEM). Die Einstellungen
// angemeldeter Benutzer stehen unter HKU\<SID> — so zeigt es die Oberfläche auch an.
[SupportedOSPlatform("windows")]
internal static class RegistryTools
{
    // Schlüssel, die nie gelöscht werden: eine Ebene unter der Wurzel (HKLM\SOFTWARE, HKLM\SYSTEM …)
    // und alles direkt darunter, was Windows zum Starten braucht.
    private static readonly string[] ProtectedKeys =
    {
        @"SYSTEM\CurrentControlSet", @"SYSTEM\CurrentControlSet\Services", @"SYSTEM\CurrentControlSet\Control",
        @"SOFTWARE\Microsoft", @"SOFTWARE\Microsoft\Windows", @"SOFTWARE\Microsoft\Windows NT", @"SOFTWARE\Policies",
    };

    private static RegistryKey Root(string hive) => hive switch
    {
        "HKLM" => RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64),
        "HKCU" => RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64),
        "HKCR" => RegistryKey.OpenBaseKey(RegistryHive.ClassesRoot, RegistryView.Registry64),
        "HKU" => RegistryKey.OpenBaseKey(RegistryHive.Users, RegistryView.Registry64),
        "HKCC" => RegistryKey.OpenBaseKey(RegistryHive.CurrentConfig, RegistryView.Registry64),
        _ => throw new ArgumentException("Unbekannter Zweig"),
    };

    private static string Clean(string path) => (path ?? "").Trim().Trim('\\');

    public static CommandRunner.Outcome List(string hive, string path)
    {
        var p = Clean(path);
        // Seit 2.9: Kontendatenbank, LSA-Geheimnisse und die Schlüssel des Agenten auch nicht anzeigen.
        // HKU bleibt lesbar (Einstellungen angemeldeter Benutzer), nur Suchen/Exportieren sperren dort.
        if (hive != "HKU" && Core.ToolRules.RegistryAccess(hive, p) == Core.ToolRules.RegAccess.Blocked)
            return new(false, 2, "Dieser Schlüssel ist gesperrt (Kontendatenbank, LSA-Geheimnisse, Agent)");
        using var root = Root(hive);
        using var key = p.Length == 0 ? root : root.OpenSubKey(p, writable: false);
        if (key is null) return new(false, 2, "Schlüssel nicht gefunden");
        var subkeys = new List<string>();
        try { subkeys = key.GetSubKeyNames().OrderBy(n => n, StringComparer.OrdinalIgnoreCase).Take(5000).ToList(); } catch { }
        var values = new List<Dictionary<string, object?>>();
        foreach (var name in key.GetValueNames().OrderBy(n => n, StringComparer.OrdinalIgnoreCase).Take(2000))
        {
            try
            {
                var kind = key.GetValueKind(name);
                var raw = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                values.Add(new()
                {
                    ["name"] = name,
                    ["type"] = TypeName(kind),
                    ["data"] = Render(kind, raw),
                });
            }
            catch { }
        }
        return new(true, 0, $"{subkeys.Count} Schlüssel, {values.Count} Werte", new { hive, path = p, subkeys, values });
    }

    public static CommandRunner.Outcome SetValue(string hive, string path, string name, string type, string data)
    {
        using var root = Root(hive);
        using var key = root.CreateSubKey(Clean(path), writable: true);
        if (key is null) return new(false, 2, "Schlüssel nicht anlegbar");
        switch (type)
        {
            case "REG_SZ": key.SetValue(name, data, RegistryValueKind.String); break;
            case "REG_EXPAND_SZ": key.SetValue(name, data, RegistryValueKind.ExpandString); break;
            case "REG_DWORD":
                if (!TryParseNumber(data, out var dw) || dw < 0 || dw > uint.MaxValue) return new(false, 2, "DWORD: Zahl von 0 bis 4294967295 (dezimal oder 0x…)");
                key.SetValue(name, unchecked((int)(uint)dw), RegistryValueKind.DWord); break;
            case "REG_QWORD":
                if (!TryParseNumber(data, out var qw)) return new(false, 2, "QWORD: Zahl (dezimal oder 0x…)");
                key.SetValue(name, qw, RegistryValueKind.QWord); break;
            case "REG_MULTI_SZ":
                key.SetValue(name, data.Replace("\r\n", "\n").Split('\n'), RegistryValueKind.MultiString); break;
            case "REG_BINARY":
                var hex = new string(data.Where(Uri.IsHexDigit).ToArray());
                if (hex.Length % 2 != 0) return new(false, 2, "Binär: gerade Anzahl Hex-Ziffern");
                key.SetValue(name, Convert.FromHexString(hex), RegistryValueKind.Binary); break;
            default: return new(false, 2, "Unbekannter Typ");
        }
        return new(true, 0, $"{(name.Length == 0 ? "(Standard)" : name)} = {Trim(data, 200)} ({type})");
    }

    public static CommandRunner.Outcome DeleteValue(string hive, string path, string name)
    {
        using var root = Root(hive);
        using var key = root.OpenSubKey(Clean(path), writable: true);
        if (key is null) return new(false, 2, "Schlüssel nicht gefunden");
        if (key.GetValue(name) is null && !key.GetValueNames().Contains(name)) return new(false, 2, "Wert nicht gefunden");
        key.DeleteValue(name);
        return new(true, 0, $"Wert {(name.Length == 0 ? "(Standard)" : name)} gelöscht");
    }

    public static CommandRunner.Outcome CreateKey(string hive, string path)
    {
        using var root = Root(hive);
        using var key = root.CreateSubKey(Clean(path), writable: false);
        return key is null ? new(false, 1, "Schlüssel nicht anlegbar") : new(true, 0, $"Schlüssel angelegt: {hive}\\{Clean(path)}");
    }

    public static CommandRunner.Outcome DeleteKey(string hive, string path)
    {
        var p = Clean(path);
        // Wurzel und erste Ebene (HKLM\SOFTWARE …) nie, und die Liste oben nicht.
        if (!p.Contains('\\') || ProtectedKeys.Any(k => string.Equals(k, p, StringComparison.OrdinalIgnoreCase)))
            return new(false, 2, "Dieser Schlüssel ist geschützt");
        using var root = Root(hive);
        using (var probe = root.OpenSubKey(p)) if (probe is null) return new(false, 2, "Schlüssel nicht gefunden");
        root.DeleteSubKeyTree(p, throwOnMissingSubKey: false);
        return new(true, 0, $"Schlüssel gelöscht: {hive}\\{p}");
    }

    // --- Seit 2.9 (Abgleich Nr. 30): suchen und exportieren ------------------------------------

    // Breitensuche ab hive\path nach Text in Schlüsselnamen, Wertnamen und/oder Daten (Groß/klein egal).
    // Grenzen: höchstens max Treffer, Zeitlimit, 200 000 besuchte Schlüssel — eine Suche über ganz HKLM
    // hält sonst die interaktive Spur minutenlang fest. Unlesbare Schlüssel werden übersprungen.
    public static CommandRunner.Outcome Search(string hive, string path, string pattern, IReadOnlyCollection<string> where, int max, TimeSpan timeout, CancellationToken ct)
    {
        if (pattern.Length == 0) return new(false, 2, "Suchtext fehlt");
        var inKeys = where.Count == 0 || where.Contains("keys");
        var inValues = where.Count == 0 || where.Contains("values");
        var inData = where.Count == 0 || where.Contains("data");
        var start = Clean(path);
        if (Core.ToolRules.RegistryAccess(hive, start) == Core.ToolRules.RegAccess.Blocked)
            return new(false, 2, "Hier wird nicht gesucht (Kontendatenbank, LSA-Geheimnisse, Agent, Benutzer-Hives)");
        using var root = Root(hive);
        var hits = new List<Dictionary<string, object?>>();
        var queue = new Queue<string>();
        queue.Enqueue(start);
        var visited = 0;
        var deadline = DateTime.UtcNow + timeout;
        var stopped = "";
        while (queue.Count > 0)
        {
            if (hits.Count >= max) { stopped = $"nach {max} Treffern angehalten"; break; }
            if (DateTime.UtcNow > deadline || ct.IsCancellationRequested) { stopped = "Zeitlimit erreicht — Ergebnis unvollständig"; break; }
            if (++visited > 200_000 || queue.Count > QueueMax) { stopped = "zu viele Schlüssel — Suche eingrenzen"; break; }
            var current = queue.Dequeue();
            RegistryKey? key;
            try { key = current.Length == 0 ? root : root.OpenSubKey(current, writable: false); }
            catch { continue; }
            if (key is null) continue;
            try
            {
                if (inValues || inData)
                {
                    string[] names;
                    try { names = key.GetValueNames(); } catch { names = Array.Empty<string>(); }
                    foreach (var name in names)
                    {
                        if (hits.Count >= max) break;
                        var nameHit = inValues && Core.ToolRules.RegistryMatch(name, pattern);
                        string data = "";
                        string type = "";
                        var dataHit = false;
                        try
                        {
                            var kind = key.GetValueKind(name);
                            type = TypeName(kind);
                            data = Render(kind, key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames));
                            dataHit = inData && Core.ToolRules.RegistryMatch(data, pattern);
                        }
                        catch { }
                        if (nameHit || dataHit)
                            hits.Add(new() { ["path"] = current, ["match"] = nameHit ? "value" : "data", ["name"] = name, ["type"] = type, ["data"] = Trim(data, 500) });
                    }
                }
                string[] subs;
                try { subs = key.GetSubKeyNames(); } catch { subs = Array.Empty<string>(); }
                foreach (var sub in subs)
                {
                    var child = current.Length == 0 ? sub : $"{current}\\{sub}";
                    // Gesperrte Bereiche weder nennen noch betreten (Sperrliste in Core/ToolRules.cs).
                    if (Core.ToolRules.RegistryAccess(hive, child) == Core.ToolRules.RegAccess.Blocked) continue;
                    if (inKeys && hits.Count < max && Core.ToolRules.RegistryMatch(sub, pattern))
                        hits.Add(new() { ["path"] = child, ["match"] = "key", ["name"] = sub, ["type"] = "", ["data"] = "" });
                    queue.Enqueue(child);
                }
            }
            finally
            {
                if (!ReferenceEquals(key, root)) key.Dispose();
            }
        }
        var text = $"{hits.Count} Treffer in {visited} Schlüsseln" + (stopped.Length > 0 ? $" ({stopped})" : "");
        return new(true, 0, text, new { hive, path = start, pattern, hits, visited, complete = stopped.Length == 0, note = stopped });
    }

    public const long ExportMaxBytes = 4 * 1024 * 1024;

    // Obergrenze der Warteschlange der Breitensuche (Review Nr. 10): ganz HKLM hätte sonst 100+ MB im Dienst.
    private const int QueueMax = 50_000;

    // .reg-Export über reg.exe (dasselbe Format wie regedit, UTF-16) in eine Zwischendatei im
    // Datenordner, dann über den Übertragungskanal von FILE_PULL zum Server (höchstens 4 MB).
    public static async Task<CommandRunner.Outcome> ExportAsync(ApiClient api, string credential, JsonElement pars, CancellationToken ct)
    {
        var hive = CommandRunner.Str(pars, "hive");
        var p = Clean(CommandRunner.Str(pars, "path"));
        var transferId = CommandRunner.Str(pars, "transferId");
        if (hive is not ("HKLM" or "HKCU" or "HKCR" or "HKU" or "HKCC")) return new(false, 2, "Unbekannter Zweig");
        if (p.Length == 0) return new(false, 2, "Schlüssel fehlt — ganze Zweige werden nicht exportiert");
        if (p.Any(c => c < 0x20 || c == '"')) return new(false, 2, "Schlüssel enthält unzulässige Zeichen");
        if (Core.ToolRules.RegistryAccess(hive, p) != Core.ToolRules.RegAccess.Allowed)
            return new(false, 2, "Dieser Schlüssel wird nicht exportiert (Kontendatenbank, LSA-Geheimnisse, Agent, Benutzer-Hives oder ein Schlüssel darüber)");
        using (var root = Root(hive))
        using (var probe = root.OpenSubKey(p))
            if (probe is null) return new(false, 2, "Schlüssel nicht gefunden");
        Config.EnsureDataDir();
        var file = Path.Combine(Config.DataDir, $"regexport-{Guid.NewGuid():N}.reg");
        try
        {
            var psi = new System.Diagnostics.ProcessStartInfo("reg.exe")
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
            };
            foreach (var a in new[] { "export", $"{hive}\\{p}", file, "/y", "/reg:64" }) psi.ArgumentList.Add(a);
            using (var proc = System.Diagnostics.Process.Start(psi))
            {
                if (proc is null) return new(false, 1, "reg.exe nicht startbar");
                ProcessJobs.Track(proc);
                var err = proc.StandardError.ReadToEndAsync(ct);
                _ = proc.StandardOutput.ReadToEndAsync(ct);
                using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
                limit.CancelAfter(TimeSpan.FromMinutes(2));
                // Die Datei wächst während des Exports: über 4 MB sofort abbrechen statt erst Hunderte MB
                // in den Datenordner schreiben zu lassen (Review Nr. 10).
                var tooBig = false;
                try
                {
                    while (!proc.HasExited)
                    {
                        var wait = proc.WaitForExitAsync(limit.Token);
                        var done = await Task.WhenAny(wait, Task.Delay(250, limit.Token));
                        limit.Token.ThrowIfCancellationRequested();
                        if (done == wait) break;
                        try { if (File.Exists(file) && new FileInfo(file).Length > ExportMaxBytes) { tooBig = true; break; } } catch { }
                    }
                }
                catch (OperationCanceledException) { try { proc.Kill(true); } catch { } return new(false, 4, "Export dauerte zu lange — Schlüssel eingrenzen"); }
                if (tooBig) { try { proc.Kill(true); proc.WaitForExit(5000); } catch { } return new(false, 2, "Export zu groß (über 4 MB) — Schlüssel eingrenzen"); }
                await proc.WaitForExitAsync(ct);
                if (proc.ExitCode != 0) return new(false, proc.ExitCode, $"reg.exe: {(await err).Trim()}");
            }
            var size = new FileInfo(file).Length;
            if (size > ExportMaxBytes) return new(false, 2, $"Export zu groß ({size / 1024} KB, höchstens 4 MB) — Schlüssel eingrenzen");
            return await FileTools.UploadAsync(api, credential, transferId, new FileInfo(file), $"{hive}\\{p}.reg", ct);
        }
        finally
        {
            try { if (File.Exists(file)) File.Delete(file); } catch { }
        }
    }

    private static bool TryParseNumber(string s, out long value)
    {
        s = (s ?? "").Trim();
        if (s.StartsWith("0x", StringComparison.OrdinalIgnoreCase))
            return long.TryParse(s[2..], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out value);
        return long.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out value);
    }

    private static string TypeName(RegistryValueKind k) => k switch
    {
        RegistryValueKind.String => "REG_SZ", RegistryValueKind.ExpandString => "REG_EXPAND_SZ",
        RegistryValueKind.DWord => "REG_DWORD", RegistryValueKind.QWord => "REG_QWORD",
        RegistryValueKind.MultiString => "REG_MULTI_SZ", RegistryValueKind.Binary => "REG_BINARY",
        _ => "REG_NONE",
    };

    private static string Render(RegistryValueKind kind, object? raw) => raw switch
    {
        null => "",
        string s => Trim(s, 4000),
        string[] a => Trim(string.Join("\n", a), 4000),
        int i => $"0x{unchecked((uint)i):x8} ({unchecked((uint)i)})",
        long l => $"0x{l:x16} ({l})",
        byte[] b => Trim(Convert.ToHexString(b.Take(1024).ToArray()), 2100) + (b.Length > 1024 ? "…" : ""),
        _ => Trim(raw.ToString() ?? "", 4000),
    };

    private static string Trim(string s, int max) => s.Length <= max ? s : s[..max] + "…";
}
