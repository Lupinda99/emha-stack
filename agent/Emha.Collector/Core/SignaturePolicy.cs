using System.Text.Json;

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

    // Wirksamer Modus (Review M3): der strengere von Richtlinie (kommt unsigniert vom Server) und dem
    // signierten Mindestmodus der angenommenen Vertrauensliste (min_mode). Ohne gültige Liste gilt die
    // Richtlinie. FromTrustList: die Liste hat den Modus angehoben — steht so in Ergebnis und Protokoll.
    public sealed record ModeChoice(Mode Mode, bool FromTrustList)
    {
        public string Text => FromTrustList ? $"{Name(Mode)}, erzwungen durch die Vertrauensliste" : Name(Mode);
    }

    public static ModeChoice EffectiveMode(Mode policy, TrustList? list)
    {
        var floor = list is null ? Mode.Off : ParseMode(list.MinMode);
        return floor > policy ? new ModeChoice(floor, true) : new ModeChoice(policy, false);
    }

    // Abgelehnt, weil die Vertrauensliste den Modus angehoben hat: der Grund im Ergebnis sagt es dazu
    // („Signatur: missing — … (Modus „enforce“ erzwungen durch die Vertrauensliste)“).
    public static Decision WithSource(Decision d, ModeChoice choice) =>
        !d.Execute && choice.FromTrustList ? d with { Text = $"{d.Text} (Modus „{Name(choice.Mode)}“ erzwungen durch die Vertrauensliste)" } : d;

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
        // Seit 2.9 (Paket B): ein Programm starten (auch in der Benutzersitzung) und eine geplante
        // Aufgabe anlegen, die später einen Befehl als SYSTEM ausführt.
        "PROCESS_START", "TASK_CREATE",
        // Review Paket B Nr. 3: bestehende Aufgaben ausführen, ein-/ausschalten und löschen — sonst baut
        // ein manipulierter Server-Kanal ohne Signatur Schutz ab (Backup-/Virenschutz-Aufgaben) oder
        // startet beliebige vorhandene SYSTEM-Aufgaben.
        "TASK_RUN", "TASK_ENABLE", "TASK_DELETE",
        // Abgleich Nr. 32: lokale Konten anlegen, Kennwort setzen, sperren/entsperren, Gruppen ändern — sonst
        // legte ein manipulierter Kanal ein Administratorkonto mit bekanntem Kennwort an. Die Befehlssignatur
        // bindet das Kennwort über secrets_sha256.
        "LOCALUSER_CREATE", "LOCALUSER_PASSWORD", "LOCALUSER_ENABLE", "LOCALUSER_GROUP",
    };

    // Auf Servern und Domänencontrollern: Neustart (Format §5) und alles, was auf dasselbe
    // hinausläuft — Herunterfahren, und die Neustart-Rückfrage, die ohne angemeldeten Benutzer (der
    // Normalfall auf Servern) sofort neu startet.
    private static readonly HashSet<string> OnServers = new(StringComparer.Ordinal) { "REBOOT", "SHUTDOWN", "REBOOT_PROMPT" };

    // Review Agent-Paket B Nr. 4: lokale Konten ändern läuft NUR signiert — unabhängig von der Richtlinie
    // „Signierte Befehle“ (die kommt unsigniert vom Server; ein übernommener Server stellte sie auf „aus“
    // und legte ein Admin-Konto mit bekanntem Kennwort an). doku stellt sie bei „aus“ gar nicht erst aus
    // (command-state.js signedAlways, command-queue.js alwaysSignedMode). Ansehen (LIST) bleibt frei.
    private static readonly HashSet<string> AlwaysEnforced = new(StringComparer.Ordinal)
    {
        "LOCALUSER_CREATE", "LOCALUSER_PASSWORD", "LOCALUSER_ENABLE", "LOCALUSER_GROUP",
    };

    public static Mode ModeFor(string type, Mode mode) => AlwaysEnforced.Contains(type) ? Mode.Enforce : mode;

    public static bool Requires(string type, bool serverClass) =>
        Always.Contains(type) || (serverClass && OnServers.Contains(type));

    public static IReadOnlyCollection<string> AlwaysSigned => Always;

    // ProductType aus HKLM\SYSTEM\CurrentControlSet\Control\ProductOptions: WinNT = Arbeitsplatz,
    // ServerNT = Server, LanmanNT = Domänencontroller. Unbekannt oder unlesbar gilt als Server —
    // im Zweifel verlangt der Agent die Signatur, statt sie zu erlassen.
    public static bool IsServerClass(string? productType) =>
        !string.Equals((productType ?? "").Trim(), "WinNT", StringComparison.OrdinalIgnoreCase);

    // CMD-Skripte (Review Welle H). Die Skriptsignatur (Format Stufe 1) bindet Name, Text und Version — nicht
    // die Argumente (params.args) und Geheimnisse (secrets), die der Server mitschickt. PowerShell bekommt sie
    // als Daten (Umgebung bzw. benannte Argumente, Tools/ScriptTools.cs); cmd.exe setzt %EMHA_NAME% dagegen als
    // TEXT in die Zeile und liest sie danach: ein Wert mit & | < > ^ " ( ) % ! oder einem Steuerzeichen wäre
    // dort Code. Ohne Befehlssignatur (sie bindet params und Geheimnisse über params_sha256/secrets_sha256)
    // gilt so ein Befehl deshalb als mismatch — in enforce läuft er nicht. doku prüft beim Anlegen dasselbe
    // (lib/signing.js unboundCmdArgument).
    public const string CmdUnsafe = "&|<>^\"()%!";

    // "" = unbedenklich, sonst der Grund — mit dem Parameternamen, nie mit dem Wert (er kann geheim sein).
    public static string UnboundCmdArgument(JsonElement command)
    {
        if (command.ValueKind != JsonValueKind.Object || !command.TryGetProperty("script", out var script) || script.ValueKind != JsonValueKind.Object)
            return "";
        if (!script.TryGetProperty("language", out var lang) || lang.ValueKind != JsonValueKind.String || lang.GetString() != "cmd") return "";
        var args = command.TryGetProperty("params", out var p) && p.ValueKind == JsonValueKind.Object && p.TryGetProperty("args", out var a) ? a : default;
        var secrets = command.TryGetProperty("secrets", out var s) ? s : default;
        foreach (var (what, obj) in new[] { ("Argument", args), ("Geheimnis", secrets) })
        {
            if (obj.ValueKind != JsonValueKind.Object) continue;
            foreach (var prop in obj.EnumerateObject())
            {
                if (prop.Value.ValueKind != JsonValueKind.String) continue;
                var value = prop.Value.GetString() ?? "";
                if (value.Any(c => c < 0x20 || CmdUnsafe.Contains(c)))
                    return $"CMD-Skript: {what} „{(prop.Name.Length > 40 ? prop.Name[..40] : prop.Name)}“ enthält Zeichen, die cmd.exe als Befehl liest " +
                           "(& | < > ^ \" ( ) % ! oder Steuerzeichen) — ohne Befehlssignatur nicht an die Signatur gebunden";
            }
        }
        return "";
    }

    // Nach der Kryptoprüfung (CommandRunner.CheckSignature): eine gültige reine Skriptsignatur (ohne
    // Befehlssignatur, ExpiresAtUtc null) deckt die Argumente eines CMD-Skripts nicht.
    public static SignatureCheck ArgumentRule(string type, JsonElement command, SignatureCheck check)
    {
        if (!check.Ok || check.ExpiresAtUtc is not null || type != "RUN_SCRIPT") return check;
        var why = UnboundCmdArgument(command);
        return why.Length == 0 ? check : new SignatureCheck(SignatureClass.Mismatch, why, check.Kid);
    }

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
