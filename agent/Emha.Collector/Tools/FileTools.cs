using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text.Json;

namespace Emha.Collector.Tools;

// Datei-Browser und Dateiübertragung (Masterplan Kap. 80, 81).
//
// Läuft als SYSTEM und sieht damit alles — deshalb steht der Zugriff je Richtlinie standardmäßig
// auf "keiner" (filesAccess), und Ändern verlangt "full". Übertragen wird ausschließlich über den
// Server in Blöcken, mit SHA-256 am Ende (FILE_PULL/FILE_PUSH); die Datei reist nie im Befehl.
[SupportedOSPlatform("windows")]
internal static class FileTools
{
    private const int ChunkSize = 8 * 1024 * 1024;
    private const long MaxBytes = 512L * 1024 * 1024;

    // Pfade, die nicht gelöscht, verschoben oder umbenannt werden — ein Klick daneben soll kein
    // Windows zerstören. Der Agent selbst gehört dazu.
    private static readonly string[] Protected =
    {
        Environment.GetFolderPath(Environment.SpecialFolder.Windows),
        Environment.GetFolderPath(Environment.SpecialFolder.System),
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
        Path.GetDirectoryName(Environment.ProcessPath ?? "") ?? "",
        Config.DataDir,
    };

    private static string Full(string path) => Path.GetFullPath(path);

    private static bool IsProtected(string path)
    {
        var full = Full(path).TrimEnd('\\');
        if (full.Length <= 3) return true; // Laufwerkswurzel
        return Protected.Where(p => p.Length > 0).Any(p =>
            string.Equals(full, p.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase) ||
            // Der eigene Ordner des Agenten samt Inhalt ist tabu; Unterordner von Windows usw. nicht
            // (dort muss man manchmal aufräumen), nur die Ordner selbst.
            (p == Config.DataDir || p == Path.GetDirectoryName(Environment.ProcessPath ?? ""))
                && full.StartsWith(p.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase));
    }

    public static CommandRunner.Outcome List(string path)
    {
        if (string.IsNullOrWhiteSpace(path))
        {
            var drives = DriveInfo.GetDrives().Select(d =>
            {
                long? free = null, total = null; var label = "";
                try { if (d.IsReady) { free = d.AvailableFreeSpace; total = d.TotalSize; label = d.VolumeLabel; } } catch { }
                return new Dictionary<string, object?>
                {
                    ["name"] = d.Name, ["path"] = d.Name, ["type"] = "drive", ["driveType"] = d.DriveType.ToString(),
                    ["label"] = label, ["free"] = free, ["size"] = total,
                };
            }).ToList();
            return new(true, 0, $"{drives.Count} Laufwerke", new { path = "", entries = drives });
        }
        var dir = new DirectoryInfo(Full(path));
        if (!dir.Exists) return new(false, 2, $"Ordner nicht gefunden: {path}");
        var entries = new List<Dictionary<string, object?>>();
        var errors = 0;
        IEnumerable<FileSystemInfo> items;
        try { items = dir.EnumerateFileSystemInfos(); }
        catch (Exception ex) { return new(false, 1, $"Kein Zugriff: {ex.Message}"); }
        foreach (var fi in items)
        {
            try
            {
                var isDir = (fi.Attributes & FileAttributes.Directory) != 0;
                entries.Add(new()
                {
                    ["name"] = fi.Name,
                    ["path"] = fi.FullName,
                    ["type"] = isDir ? "dir" : "file",
                    ["size"] = isDir ? null : ((FileInfo)fi).Length,
                    ["modified"] = fi.LastWriteTimeUtc.ToString("o"),
                    ["hidden"] = (fi.Attributes & FileAttributes.Hidden) != 0,
                    ["system"] = (fi.Attributes & FileAttributes.System) != 0,
                    ["link"] = (fi.Attributes & FileAttributes.ReparsePoint) != 0,
                });
            }
            catch { errors++; }
            if (entries.Count >= 5000) break;
        }
        entries.Sort((a, b) =>
        {
            var d = string.Compare((string?)a["type"] == "dir" ? "0" : "1", (string?)b["type"] == "dir" ? "0" : "1", StringComparison.Ordinal);
            return d != 0 ? d : string.Compare((string?)a["name"], (string?)b["name"], StringComparison.OrdinalIgnoreCase);
        });
        return new(true, 0, $"{entries.Count} Einträge{(errors > 0 ? $", {errors} nicht lesbar" : "")}{(entries.Count >= 5000 ? " (gekürzt)" : "")}",
            new { path = dir.FullName, parent = dir.Parent?.FullName ?? "", entries });
    }

    public static CommandRunner.Outcome Hash(string path)
    {
        var f = new FileInfo(Full(path));
        if (!f.Exists) return new(false, 2, "Datei nicht gefunden");
        using var s = f.OpenRead();
        var hash = Convert.ToHexString(SHA256.HashData(s)).ToLowerInvariant();
        return new(true, 0, $"SHA-256 {hash}", new { path = f.FullName, size = f.Length, sha256 = hash });
    }

    public static CommandRunner.Outcome Mkdir(string path)
    {
        var d = Directory.CreateDirectory(Full(path));
        return new(true, 0, $"Ordner angelegt: {d.FullName}");
    }

    public static CommandRunner.Outcome Rename(string path, string newName)
    {
        if (newName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || newName is "." or "..") return new(false, 2, "Ungültiger Name");
        var full = Full(path);
        if (IsProtected(full)) return new(false, 2, "Dieser Pfad ist geschützt");
        var target = Path.Combine(Path.GetDirectoryName(full) ?? "", newName);
        if (Directory.Exists(full)) Directory.Move(full, target);
        else if (File.Exists(full)) File.Move(full, target);
        else return new(false, 2, "Nicht gefunden");
        return new(true, 0, $"Umbenannt in {newName}");
    }

    public static CommandRunner.Outcome CopyOrMove(string path, string target, bool move, CancellationToken ct)
    {
        var src = Full(path);
        var dst = Full(target);
        if (move && IsProtected(src)) return new(false, 2, "Dieser Pfad ist geschützt");
        // Ziel ist ein vorhandener Ordner → hinein, mit gleichem Namen.
        if (Directory.Exists(dst)) dst = Path.Combine(dst, Path.GetFileName(src.TrimEnd('\\')));
        if (File.Exists(dst) || Directory.Exists(dst)) return new(false, 2, $"Ziel existiert bereits: {dst}");
        if (File.Exists(src))
        {
            if (move) File.Move(src, dst); else File.Copy(src, dst);
        }
        else if (Directory.Exists(src))
        {
            if (move) Directory.Move(src, dst);
            else CopyDirectory(src, dst, ct);
        }
        else return new(false, 2, "Quelle nicht gefunden");
        return new(true, 0, $"{(move ? "Verschoben" : "Kopiert")} nach {dst}");
    }

    private static void CopyDirectory(string src, string dst, CancellationToken ct)
    {
        Directory.CreateDirectory(dst);
        foreach (var f in Directory.EnumerateFiles(src))
        {
            ct.ThrowIfCancellationRequested();
            File.Copy(f, Path.Combine(dst, Path.GetFileName(f)));
        }
        foreach (var d in Directory.EnumerateDirectories(src))
        {
            // Verknüpfungen (Junctions) nicht verfolgen — sonst kopiert "Dokumente" halb C:\.
            if ((File.GetAttributes(d) & FileAttributes.ReparsePoint) != 0) continue;
            CopyDirectory(d, Path.Combine(dst, Path.GetFileName(d)), ct);
        }
    }

    public static CommandRunner.Outcome Delete(string path, bool recursive)
    {
        var full = Full(path);
        if (IsProtected(full)) return new(false, 2, "Dieser Pfad ist geschützt");
        if (File.Exists(full)) { File.Delete(full); return new(true, 0, "Datei gelöscht"); }
        if (Directory.Exists(full))
        {
            if (!recursive && Directory.EnumerateFileSystemEntries(full).Any()) return new(false, 2, "Ordner ist nicht leer");
            Directory.Delete(full, recursive);
            return new(true, 0, "Ordner gelöscht");
        }
        return new(false, 2, "Nicht gefunden");
    }

    // Gerät → Server, in Blöcken. Bricht ein Block ab, wird er bis zu dreimal wiederholt; der Server
    // nimmt nur lückenlos an (Versatz muss stimmen).
    public static async Task<CommandRunner.Outcome> PullAsync(ApiClient api, string credential, JsonElement pars, CancellationToken ct)
    {
        var id = CommandRunner.Str(pars, "transferId");
        var f = new FileInfo(Full(CommandRunner.Str(pars, "path")));
        if (!f.Exists) return new(false, 2, "Datei nicht gefunden");
        if (f.Length > MaxBytes) return new(false, 2, "Datei zu groß (höchstens 512 MB)");
        return await UploadAsync(api, credential, id, f, f.Name, ct);
    }

    // Eine Datei in Blöcken an eine Übertragung schicken (FILE_PULL; seit 2.9 auch REG_EXPORT).
    public static async Task<CommandRunner.Outcome> UploadAsync(ApiClient api, string credential, string id, FileInfo f, string label, CancellationToken ct)
    {
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[ChunkSize];
        long offset = 0;
        await using (var s = new FileStream(f.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            int n;
            while ((n = await s.ReadAsync(buffer.AsMemory(0, ChunkSize), ct)) > 0)
            {
                sha.AppendData(buffer, 0, n);
                ApiClient.Result r = new(false, 0, "");
                for (var attempt = 1; attempt <= 3; attempt++)
                {
                    r = await api.PutBytesAsync(credential, $"/api/agent/v1/transfers/{Uri.EscapeDataString(id)}/chunk?offset={offset}", buffer, n, ct);
                    if (r.Ok || ((int)r.Status >= 400 && (int)r.Status < 500 && (int)r.Status != 429)) break;
                    await Task.Delay(TimeSpan.FromSeconds(attempt * 3), ct);
                }
                if (!r.Ok) return new(false, 1, $"Übertragung abgebrochen bei {offset} Bytes: {ApiClient.Describe(r)}");
                offset += n;
            }
        }
        var hash = Convert.ToHexString(sha.GetHashAndReset()).ToLowerInvariant();
        var done = await api.PostJsonAsync(credential, $"/api/agent/v1/transfers/{Uri.EscapeDataString(id)}/complete",
            JsonSerializer.Serialize(new { size = offset, sha256 = hash }), ct);
        return done.Ok
            ? new(true, 0, $"{label}: {offset} Bytes übertragen, SHA-256 {hash}")
            : new(false, 1, $"Abschluss abgelehnt: {ApiClient.Describe(done)}");
    }

    // Server → Gerät. Erst in eine Zwischendatei neben dem Ziel, Prüfsumme vergleichen, dann an
    // Ort und Stelle — eine halb geschriebene Datei steht nie unter dem Zielnamen.
    public static async Task<CommandRunner.Outcome> PushAsync(ApiClient api, string credential, JsonElement pars, CancellationToken ct)
    {
        var id = CommandRunner.Str(pars, "transferId");
        var target = Full(CommandRunner.Str(pars, "path"));
        var expected = CommandRunner.Str(pars, "sha256").ToLowerInvariant();
        var overwrite = CommandRunner.Bool(pars, "overwrite");
        if (Directory.Exists(target)) return new(false, 2, "Das Ziel ist ein Ordner — vollständigen Dateipfad angeben");
        if (File.Exists(target) && !overwrite) return new(false, 2, "Datei existiert bereits (Überschreiben nicht gewählt)");
        if (IsProtected(target)) return new(false, 2, "Dieser Pfad ist geschützt");
        var dir = Path.GetDirectoryName(target);
        if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return new(false, 2, "Zielordner existiert nicht");
        var temp = target + ".emha-part";
        try
        {
            var r = await api.DownloadToFileAsync(credential, $"/api/agent/v1/transfers/{Uri.EscapeDataString(id)}/content", temp, ct);
            if (!r.Ok) return new(false, 1, $"Herunterladen fehlgeschlagen: {ApiClient.Describe(r)}");
            string hash;
            await using (var s = File.OpenRead(temp)) hash = Convert.ToHexString(await SHA256.HashDataAsync(s, ct)).ToLowerInvariant();
            if (hash != expected) return new(false, 6, "Prüfsumme stimmt nicht — Datei verworfen");
            File.Move(temp, target, overwrite);
            return new(true, 0, $"{Path.GetFileName(target)} gespeichert ({new FileInfo(target).Length} Bytes)");
        }
        finally
        {
            try { if (File.Exists(temp)) File.Delete(temp); } catch { }
        }
    }
}
