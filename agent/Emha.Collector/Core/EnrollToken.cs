using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace Emha.Collector.Core;

// Enrollment-Token aus einer Datei (--enroll-file, Agent 2.7).
//
// Für das Wiederanlauf-Skript (P1-7) und für Verteilwerkzeuge, die keine Registry schreiben
// wollen: der Token steht dann weder auf der Befehlszeile (Prozessliste, Ereignis 4688,
// EDR-Protokolle) noch in HKLM, wo jeder angemeldete Benutzer lesen kann. Ein vorübergehend
// gescheiterter Token wird DPAPI-geschützt im Datenordner weitergeführt (Config.SavePendingToken).
//
// Gelöscht wird die Datei NUR, wenn sie wirklich einen Token enthielt (Review 2026-09-26): ein
// vertippter Pfad (--enroll-file C:\wichtig.txt) darf nichts zerstören. Und ohne Lücke zwischen
// Prüfen und Löschen: auf Windows wird die Datei mit Lese- und Löschrecht und OHNE Freigabe für
// andere geöffnet, über diesen Handle gelesen und — nur bei gültigem Inhalt — über denselben
// Handle zum Löschen markiert (SetFileInformationByHandle). Niemand kann sie in der Zwischenzeit
// austauschen, umbenennen oder ersetzen. Unter Linux (nur die Tests) derselbe Ablauf mit
// FileShare.None und File.Delete.
internal static class EnrollToken
{
    private static readonly Regex Shape = new("^emha_[A-Za-z0-9_-]{20,200}$", RegexOptions.Compiled);
    private const int MaxFileBytes = 4096;

    public static bool IsPlausible(string? token) => token is not null && Shape.IsMatch(token);

    // Seit 2.7.3: der Token darf im DATEINAMEN der MSI stehen („…_emha_<43 Zeichen>.msi"), damit
    // ein Doppelklick genuegt — ohne Skript und ohne msiexec-Eigenschaft. Die Datei selbst bleibt
    // byteidentisch und damit signierbar (AP-1); das Paket reicht ihren Pfad als [OriginalDatabase]
    // durch. Der letzte Treffer zaehlt; ein Zusatz des Browsers wie " (1)" stoert nicht.
    private static readonly Regex InName = new("emha_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])", RegexOptions.Compiled);

    public static string FromFileName(string? path)
    {
        if (string.IsNullOrWhiteSpace(path)) return "";
        var matches = InName.Matches(Path.GetFileName(path.Trim().Trim('"')));
        return matches.Count > 0 ? matches[^1].Value : "";
    }

    // Erste nicht leere Zeile, BOM und Leerraum entfernt.
    internal static string FirstLine(string text) =>
        text.TrimStart('\uFEFF').Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.Length > 0) ?? "";

    // Rückgabe: Token oder null mit Fehlertext. deleteError: gesetzt, wenn eine gültige Datei nicht
    // gelöscht werden konnte — der Aufrufer protokolliert das laut.
    public static string? ReadAndDelete(string path, out string error, out string deleteError)
    {
        error = "";
        deleteError = "";
        if (string.IsNullOrWhiteSpace(path)) { error = "Kein Dateipfad angegeben"; return null; }
        try
        {
            return OperatingSystem.IsWindows()
                ? ReadWindows(path, out error, out deleteError)
                : ReadPortable(path, out error, out deleteError);
        }
        catch (FileNotFoundException) { error = $"Datei nicht gefunden: {path}"; return null; }
        catch (DirectoryNotFoundException) { error = $"Datei nicht gefunden: {path}"; return null; }
        catch (Exception ex) { error = $"Datei nicht lesbar: {ex.Message}"; return null; }
    }

    private static string? Validate(byte[] data, int length, out string error)
    {
        error = "";
        if (length > MaxFileBytes) { error = "Datei ist zu groß für einen Token — nicht gelöscht"; return null; }
        var token = FirstLine(Encoding.UTF8.GetString(data, 0, length));
        if (!IsPlausible(token)) { error = "Datei enthält keinen gültigen Token (erwartet emha_…) — nicht gelöscht"; return null; }
        return token;
    }

    private static byte[] ReadCapped(Stream s, out int length)
    {
        var buf = new byte[MaxFileBytes + 1];
        length = 0;
        int n;
        while (length < buf.Length && (n = s.Read(buf, length, buf.Length - length)) > 0) length += n;
        return buf;
    }

    private static string? ReadPortable(string path, out string error, out string deleteError)
    {
        deleteError = "";
        using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None);
        var buf = ReadCapped(fs, out var len);
        var token = Validate(buf, len, out error);
        if (token is null) return null;
        try { File.Delete(path); } catch (Exception ex) { deleteError = ex.Message; }
        return token;
    }

    private static string? ReadWindows(string path, out string error, out string deleteError)
    {
        deleteError = "";
        const uint GENERIC_READ = 0x80000000, DELETE = 0x00010000, OPEN_EXISTING = 3;
        using var handle = CreateFileW(path, GENERIC_READ | DELETE, 0 /* keine Freigabe */, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
        if (handle.IsInvalid)
        {
            var err = Marshal.GetLastWin32Error();
            if (err is 2 or 3) throw new FileNotFoundException(path);
            throw new IOException($"Fehler {err} beim Öffnen");
        }
        string? token;
        using (var fs = new FileStream(handle, FileAccess.Read, 1, false))
        {
            var buf = ReadCapped(fs, out var len);
            token = Validate(buf, len, out error);
            if (token is null) return null;
            var info = new FILE_DISPOSITION_INFO { DeleteFile = true };
            if (!SetFileInformationByHandle(handle, 4 /* FileDispositionInfo */, ref info, (uint)Marshal.SizeOf<FILE_DISPOSITION_INFO>()))
                deleteError = $"Fehler {Marshal.GetLastWin32Error()} beim Löschen";
        }
        return token;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FILE_DISPOSITION_INFO
    {
        [MarshalAs(UnmanagedType.U1)] public bool DeleteFile;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode,
        IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle hFile, int fileInformationClass,
        ref FILE_DISPOSITION_INFO lpFileInformation, uint dwBufferSize);
}
