using System.Text.RegularExpressions;

namespace Emha.Collector.Core;

// Enrollment-Token aus einer Datei (--enroll-file, Agent 2.7).
//
// Für das Wiederanlauf-Skript (P1-7) und für Verteilwerkzeuge, die keine Registry schreiben
// wollen: der Token steht dann weder auf der Befehlszeile (Prozessliste, Ereignis 4688,
// EDR-Protokolle) noch in HKLM, wo jeder angemeldete Benutzer lesen kann. Die Datei wird nach dem
// Lesen gelöscht — auch wenn die Registrierung danach scheitert; ein vorübergehend gescheiterter
// Token wird DPAPI-geschützt im Datenordner weitergeführt (Config.SavePendingToken).
internal static class EnrollToken
{
    private static readonly Regex Shape = new("^emha_[A-Za-z0-9_-]{20,200}$", RegexOptions.Compiled);
    private const int MaxFileBytes = 4096;

    public static bool IsPlausible(string? token) => token is not null && Shape.IsMatch(token);

    // Liest den Token (erste nicht leere Zeile, BOM und Leerraum entfernt) und löscht die Datei.
    // Rückgabe: Token oder null mit Fehlertext. deleteError: gesetzt, wenn die Datei nicht gelöscht
    // werden konnte — der Aufrufer protokolliert das laut.
    public static string? ReadAndDelete(string path, out string error, out string deleteError)
    {
        error = "";
        deleteError = "";
        if (string.IsNullOrWhiteSpace(path)) { error = "Kein Dateipfad angegeben"; return null; }
        string? token = null;
        try
        {
            var info = new FileInfo(path);
            if (!info.Exists) { error = $"Datei nicht gefunden: {path}"; return null; }
            if (info.Length > MaxFileBytes) { error = "Datei ist zu groß für einen Token"; }
            else
            {
                var text = File.ReadAllText(path).TrimStart('﻿');
                token = text.Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.Length > 0) ?? "";
                if (!IsPlausible(token)) { error = "Datei enthält keinen gültigen Token (erwartet emha_…)"; token = null; }
            }
        }
        catch (Exception ex)
        {
            error = $"Datei nicht lesbar: {ex.Message}";
            token = null;
        }
        // Löschen in jedem Fall — auch eine unbrauchbare Datei soll nicht als Rest liegen bleiben.
        try
        {
            if (File.Exists(path)) File.Delete(path);
        }
        catch (Exception ex)
        {
            deleteError = ex.Message;
        }
        return token;
    }
}
