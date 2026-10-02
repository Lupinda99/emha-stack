namespace Emha.Collector.Core;

// Welche Befehle eine Signatur brauchen und was ohne gültige Signatur passiert (Agent 2.8,
// Signaturformat v1 §5). Rein und ohne Seiteneffekte.
//
// Die Liste der signaturpflichtigen Typen steht FEST im Agenten. Käme sie vom Server, könnte ein
// übernommener Server sie einfach leeren. Dieselbe Liste führt doku in command-state.js
// (Feld signed) — weicht sie ab, scheitern in enforce Befehle, die der Server unsigniert schickt.
internal static class SignaturePolicy
{
    public enum Mode { Off, Warn, Enforce }

    // Fehlendes Feld, leerer oder unbekannter Wert → off (heutiges Verhalten). Groß/klein egal.
    public static Mode ParseMode(string? text) => (text ?? "").Trim().ToLowerInvariant() switch
    {
        "warn" => Mode.Warn,
        "enforce" => Mode.Enforce,
        _ => Mode.Off,
    };

    public static string Name(Mode m) => m switch { Mode.Warn => "warn", Mode.Enforce => "enforce", _ => "off" };

    // Code ausführen, Dateien schreiben oder übertragen, Registry schreiben — und das Terminal
    // (nur die Sitzungsöffnung ist signierbar, die Eingaben laufen über den Server).
    private static readonly HashSet<string> Always = new(StringComparer.Ordinal)
    {
        "RUN_POWERSHELL", "RUN_CMD", "RUN_SCRIPT", "TERMINAL_OPEN",
        // Datei-Schreiben/-Übertragen zum Gerät: alle Dateibefehle mit filesAccess "full"
        // (command-state.js capabilityLevel). Kopieren/Umbenennen reicht für eine Hintertür
        // (sethc.exe ersetzen), Löschen für Datenverlust.
        "FILE_PUSH", "FILE_MKDIR", "FILE_RENAME", "FILE_COPY", "FILE_MOVE", "FILE_DELETE",
        "REG_SET_VALUE", "REG_DELETE_VALUE", "REG_CREATE_KEY", "REG_DELETE_KEY",
        // Lädt eine EXE von der Fernsteuerungs-Adresse und startet sie als SYSTEM, ohne
        // Authenticode — ohne Signatur wäre das der Weg an enforce vorbei (Format §5 nennt den Typ
        // nicht; Review 2026-10-02).
        "REMOTE_INSTALL",
    };

    // Auf Servern und Domänencontrollern: Neustart (Format §5) und alles, was auf dasselbe
    // hinausläuft — Herunterfahren, und die Neustart-Rückfrage, die ohne angemeldeten Benutzer (der
    // Normalfall auf Servern) sofort neu startet.
    private static readonly HashSet<string> OnServers = new(StringComparer.Ordinal) { "REBOOT", "SHUTDOWN", "REBOOT_PROMPT" };

    public static bool Requires(string type, bool serverClass) =>
        Always.Contains(type) || (serverClass && OnServers.Contains(type));

    public static IReadOnlyCollection<string> AlwaysSigned => Always;

    // ProductType aus HKLM\SYSTEM\CurrentControlSet\Control\ProductOptions: WinNT = Arbeitsplatz,
    // ServerNT = Server, LanmanNT = Domänencontroller. Unbekannt oder unlesbar gilt als Server —
    // im Zweifel verlangt der Agent die Signatur, statt sie zu erlassen.
    public static bool IsServerClass(string? productType) =>
        !string.Equals((productType ?? "").Trim(), "WinNT", StringComparison.OrdinalIgnoreCase);

    public sealed record Decision(bool Execute, bool Report, string Class, string Text);

    // Was mit einem Befehl geschieht. check == null heißt: gar nicht geprüft (off oder nicht
    // signaturpflichtig).
    //   off       → ausführen, nichts melden (heutiges Verhalten)
    //   warn      → ausführen, Klasse im Ergebnis
    //   enforce   → nur bei ok ausführen; sonst failed mit „Signatur: <Klasse>"
    public static Decision Decide(Mode mode, bool required, SignatureCheck? check)
    {
        if (mode == Mode.Off || !required) return new(true, false, "", "");
        if (check is null) return new(mode != Mode.Enforce, true, SignatureClass.Invalid, "Signatur: invalid — nicht geprüft");
        if (mode == Mode.Warn) return new(true, true, check.Class, check.Text);
        return new(check.Ok, true, check.Class, check.Text);
    }
}
