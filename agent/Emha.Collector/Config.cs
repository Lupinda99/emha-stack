using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32;

namespace Emha.Collector;

// Wo der Collector seine Einstellungen und sein Credential hat — und warum dort.
//
// Die Registrierungsdaten kommen aus HKLM\SOFTWARE\EMHA\Collector, gesetzt vom MSI-Paket. Das
// Credential dagegen liegt NICHT in der Registry: HKLM\SOFTWARE ist für jeden angemeldeten
// Benutzer lesbar. Ein Credential, mit dem man Daten in die Dokumentation eines Kunden einliefern
// kann, gehört nicht in einen Schlüssel, den jeder Praktikant auslesen kann.
//
// Stattdessen eine Datei unter C:\ProgramData\EMHA\Collector\, mit DPAPI an DIESE Maschine
// gebunden (LocalMachine) und zusätzlich per Zugriffsliste auf SYSTEM und Administratoren
// beschränkt. Beides zusammen: kopiert jemand die Datei auf einen anderen Rechner, ist sie dort
// wertlos; und auf diesem Rechner kommt ein normaler Benutzer gar nicht erst heran.
[SupportedOSPlatform("windows")]
internal static class Config
{
    private const string RegistryPath = @"SOFTWARE\EMHA\Collector";
    private const string EnrollmentTokenValue = "EnrollmentToken";

    public static string DataDir => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "EMHA", "Collector");

    public static string CredentialFile => Path.Combine(DataDir, "credential.bin");

    // Deinstallation per Befehl (2.7, SelfUninstall.cs): Kopie der EXE und Protokoll liegen hier —
    // im Datenordner, den nur SYSTEM und Administratoren lesen und beschreiben (statt %TEMP%, wo
    // ein anderer Prozess die Datei zwischen Kopieren und Starten austauschen könnte). RemoveDataDir
    // lässt diesen Unterordner stehen; der Deinstallationslauf räumt ihn zuletzt selbst weg.
    public const string UninstallDirName = "uninstall";
    public static string UninstallDir => Path.Combine(DataDir, UninstallDirName);

    // Liegt im Datenordner noch etwas außer dem Deinstallationsordner?
    public static bool DataDirHasLeftovers()
    {
        try
        {
            return Directory.Exists(DataDir) && Directory.EnumerateFileSystemEntries(DataDir)
                .Any(e => !string.Equals(Path.GetFileName(e), UninstallDirName, StringComparison.OrdinalIgnoreCase));
        }
        catch
        {
            return true;
        }
    }
    public static string SpoolDir => Path.Combine(DataDir, "spool");
    public static string LogFile => Path.Combine(DataDir, "collector.log");

    // Die einzige Datei hier, die absichtlich fuer jeden lesbar ist: das Tray-Symbol laeuft in der
    // Sitzung des angemeldeten Benutzers und kommt an den restlichen Ordner nicht heran (siehe
    // Tray.cs). Sie enthaelt drei Felder und kein Geheimnis.
    public static string StatusFile => Path.Combine(DataDir, "status.json");

    // Ausgeführte Befehls-IDs (Kap. 129). Liegt im geschützten Ordner; die letzten 1000 reichen,
    // weil der Server Befehle nach spätestens einem Tag als abgelaufen betrachtet.
    public static string CommandHistoryFile => Path.Combine(DataDir, "commands.json");

    public static HashSet<string> LoadCommandHistory()
    {
        try
        {
            if (!File.Exists(CommandHistoryFile)) return new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var list = System.Text.Json.JsonSerializer.Deserialize<List<string>>(File.ReadAllText(CommandHistoryFile)) ?? new();
            return new HashSet<string>(list, StringComparer.OrdinalIgnoreCase);
        }
        catch
        {
            return new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        }
    }

    public static void SaveCommandHistory(HashSet<string> ids)
    {
        try
        {
            EnsureDataDir();
            var list = ids.ToList();
            if (list.Count > 1000) list = list.Skip(list.Count - 1000).ToList();
            File.WriteAllText(CommandHistoryFile, System.Text.Json.JsonSerializer.Serialize(list), new UTF8Encoding(false));
        }
        catch (Exception ex)
        {
            Log($"Befehlshistorie: konnte nicht schreiben — {ex.Message}");
        }
    }

    // --- Registry ---------------------------------------------------------------------------

    private static RegistryKey? OpenKey(bool writable = false)
    {
        // Explizit die 64-Bit-Sicht: unter WOW64 landet man sonst in Wow6432Node und findet
        // die vom MSI geschriebenen Werte nicht.
        using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        return hklm.OpenSubKey(RegistryPath, writable);
    }

    public static string ServerUrl
    {
        get
        {
            try
            {
                using var key = OpenKey();
                var url = key?.GetValue("ServerUrl")?.ToString()?.Trim() ?? "";
                return NormalizeServerUrl(url, "Registry");
            }
            catch
            {
                return "";
            }
        }
    }

    // https-Zwang (Sicherheitsbericht 2026-09-22, Abschnitt 1.3 / AP-3).
    //
    // Bis hierher nahm der Collector jede Zeichenkette als Serveradresse — aus der Registry wie von
    // der Kommandozeile. Ein "http://" durch Tippfehler, falsches GPO oder einen lokalen Angreifer
    // mit Schreibrecht auf HKLM verschickte das Bearer-Credential im Klartext, ohne Warnung und
    // ohne Spur. Genau die Sorte Fehler, die nie auffällt, weil danach alles funktioniert.
    //
    // Die einzige Ausnahme ist localhost: gegen eine lokale Testinstanz gibt es keine Leitung, auf
    // der jemand mithören könnte, und ohne diese Ausnahme ließe sich der Agent nicht mehr gegen
    // eine Entwicklungsumgebung laufen lassen.
    //
    // Abgelehnt heißt leer: der Aufrufer behandelt eine leere Adresse bereits als "keine
    // Serveradresse" und bricht mit einer verständlichen Meldung ab. Der Grund steht im Protokoll.
    public static string NormalizeServerUrl(string raw, string source)
    {
        var url = (raw ?? "").Trim().TrimEnd('/');
        if (url.Length == 0) return "";

        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri))
        {
            Log($"Serveradresse aus {source} abgelehnt: „{url}“ ist keine vollständige Adresse (erwartet https://…).");
            return "";
        }
        if (uri.Scheme == Uri.UriSchemeHttps) return url;
        if (uri.Scheme == Uri.UriSchemeHttp && IsLocal(uri.Host))
        {
            Log($"Serveradresse aus {source}: unverschlüsseltes http nur wegen {uri.Host} zugelassen (lokaler Test).");
            return url;
        }
        Log($"Serveradresse aus {source} ABGELEHNT: „{url}“. Der Agent spricht ausschließlich über https; " +
            "ein Credential darf nicht unverschlüsselt über das Netz gehen. Adresse korrigieren (https://…).");
        return "";
    }

    private static bool IsLocal(string host) =>
        string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase) ||
        host == "127.0.0.1" || host == "::1" || host == "[::1]";

    // Registry (vom MSI) zuerst, dann der weitergeführte Token aus --enroll/--enroll-file (2.7).
    public static string ReadEnrollmentToken()
    {
        try
        {
            using var key = OpenKey();
            var fromRegistry = key?.GetValue(EnrollmentTokenValue)?.ToString()?.Trim() ?? "";
            if (fromRegistry.Length > 0) return fromRegistry;
        }
        catch
        {
            // weiter mit der Datei
        }
        return ReadProtected(PendingTokenFile);
    }

    public static bool HasEnrollmentToken() => ReadEnrollmentToken().Length > 0;

    // Seit 2.7: ein von Hand übergebener Token (--enroll <t>, --enroll-file), dessen Registrierung
    // nur vorübergehend gescheitert ist, wird hier weitergeführt — DPAPI-geschützt und im Ordner,
    // den nur SYSTEM und Administratoren lesen, nicht im für alle lesbaren HKLM.
    public static string PendingTokenFile => Path.Combine(DataDir, "enroll-token.bin");
    public static string EnrollStateFile => Path.Combine(DataDir, "enroll-state.txt");

    public static void SavePendingToken(string token)
    {
        try
        {
            WriteProtected(PendingTokenFile, token);
            Log("Enrollment-Token für den nächsten Versuch geschützt abgelegt (enroll-token.bin).");
        }
        catch (Exception ex)
        {
            Log($"Enrollment-Token konnte nicht abgelegt werden — die Registrierung muss von Hand wiederholt werden: {ex.Message}");
        }
    }

    public static Core.RetryState LoadEnrollState()
    {
        try { return Core.RetryState.Parse(File.Exists(EnrollStateFile) ? File.ReadAllText(EnrollStateFile) : ""); }
        catch { return new Core.RetryState(); }
    }

    public static void SaveEnrollState(Core.RetryState state)
    {
        try
        {
            if (state.Failures == 0)
            {
                if (File.Exists(EnrollStateFile)) File.Delete(EnrollStateFile);
                return;
            }
            EnsureDataDir();
            File.WriteAllText(EnrollStateFile, state.Serialize(), new UTF8Encoding(false));
        }
        catch
        {
            // Ohne Zustandsdatei beginnt die Pause beim nächsten Start von vorn — harmlos.
        }
    }

    // Nach erfolgreicher Registrierung wird der Klartext-Token entfernt. Er wird nicht mehr
    // gebraucht (Masterplan Kap. 49), und jede Minute, die er länger lesbar in der Registry steht,
    // ist eine Minute, in der ihn jemand abschreiben kann.
    //
    // Seit AP-1 (Sicherheitsbericht 1.8) auch bei ENDGÜLTIGER Ablehnung — 401/403 vom Server.
    // Vorher lief das hier nur nach Erfolg, und weil RunSetup im MSI mit Return="ignore" läuft,
    // blieb nach einer gescheiterten Registrierung (Token abgelaufen, Profil widerrufen) ein für
    // jeden angemeldeten Benutzer lesbarer Klartext-Token unbegrenzt in HKLM stehen. Bei einem
    // Netzfehler wird er NICHT gelöscht: dann ist der Token in Ordnung und der nächste Versuch
    // braucht ihn.
    //
    // Der Fehlschlag wird ab jetzt protokolliert statt still geschluckt. Ein Token, den wir
    // löschen wollten und nicht konnten, ist eine offene Sache und keine Nebensächlichkeit.
    public static void ClearEnrollmentToken(string reason = "")
    {
        try
        {
            if (File.Exists(PendingTokenFile))
            {
                File.Delete(PendingTokenFile);
                Log($"Weitergeführter Enrollment-Token entfernt{Because(reason)}.");
            }
        }
        catch (Exception ex)
        {
            Log($"ACHTUNG: enroll-token.bin konnte nicht entfernt werden — {ex.Message}");
        }
        try
        {
            using var key = OpenKey(writable: true);
            if (key is null)
            {
                Log($"Enrollment-Token konnte NICHT entfernt werden{Because(reason)}: Registrierungsschlüssel nicht lesbar.");
                return;
            }
            if (key.GetValue(EnrollmentTokenValue) is null) return;
            key.DeleteValue(EnrollmentTokenValue, throwOnMissingValue: false);
            Log($"Enrollment-Token aus der Registry entfernt{Because(reason)}.");
        }
        catch (Exception ex)
        {
            // Kein Schreibrecht auf die Registry — dann bleibt der Token stehen. Das ist kein
            // Grund, den Lauf als Fehler zu werten, aber es muss jemand sehen können.
            Log($"ACHTUNG: Enrollment-Token konnte NICHT aus der Registry entfernt werden{Because(reason)} — {ex.Message}. " +
                $"Er steht weiterhin im Klartext unter HKLM\\{RegistryPath}\\{EnrollmentTokenValue} und ist für jeden " +
                "angemeldeten Benutzer lesbar. Von Hand entfernen oder das Profil in doku widerrufen.");
        }
    }

    private static string Because(string reason) => reason.Length > 0 ? $" ({reason})" : "";

    // --- Vollstaendiges Entfernen -------------------------------------------------------------

    // Was der Collector im Betrieb anlegt, raeumt der Installer NICHT weg: er kennt nur die
    // Dateien, die er selbst kopiert hat. Credential, Warteschlange, Protokoll und Statusdatei
    // entstehen erst beim ersten Lauf und blieben nach dem Deinstallieren liegen — darunter
    // gesammelte Inventardaten und ein maschinengebundenes Credential, das der Rechner nicht
    // mehr braucht.
    public static void RemoveDataDir(Action<string> report)
    {
        try
        {
            if (!Directory.Exists(DataDir)) { report($"Datenordner war nicht vorhanden: {DataDir}"); return; }

            // Die Vererbung ist auf diesem Ordner abgeschaltet und nur SYSTEM und Administratoren
            // stehen drin (siehe RestrictToAdminsAndSystem). Aus dem Installer heraus laeuft das
            // als SYSTEM, von Hand als Administrator — beide kommen heran.
            //
            // Seit 2.7 alles AUSSER dem Deinstallationsordner: aus ihm laeuft gerade die Kopie, die
            // diese Deinstallation per Befehl angestossen hat (SelfUninstall.cs). Sie loescht ihn
            // am Ende selbst. Ohne diese Ausnahme scheiterte das Loeschen an der laufenden EXE,
            // und je nach Reihenfolge bliebe sogar das Credential liegen.
            foreach (var entry in Directory.EnumerateFileSystemEntries(DataDir).ToList())
            {
                if (string.Equals(Path.GetFileName(entry), UninstallDirName, StringComparison.OrdinalIgnoreCase)) continue;
                if (Directory.Exists(entry)) Directory.Delete(entry, recursive: true);
                else File.Delete(entry);
            }
            if (!Directory.EnumerateFileSystemEntries(DataDir).Any()) Directory.Delete(DataDir);
            report($"Datenordner entfernt: {DataDir}");

            // Der Elternordner gehoert uns ebenfalls, aber nur, wenn nichts anderes darin liegt.
            var parent = Path.GetDirectoryName(DataDir);
            if (parent is not null && Directory.Exists(parent) &&
                !Directory.EnumerateFileSystemEntries(parent).Any())
            {
                Directory.Delete(parent);
            }
        }
        catch (Exception ex)
        {
            report($"Datenordner konnte nicht entfernt werden: {ex.Message}");
        }
    }

    // Die Werte unter HKLM\SOFTWARE\EMHA\Collector setzt das MSI-Paket und entfernt sie beim
    // Deinstallieren auch wieder. Der Schluessel selbst und der Elternschluessel EMHA bleiben je
    // nach Installer-Verhalten stehen; hier wird beides ausdruecklich geloescht, damit nach dem
    // Entfernen wirklich nichts uebrig ist.
    public static void RemoveRegistry(Action<string> report)
    {
        try
        {
            using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
            using (var software = hklm.OpenSubKey(@"SOFTWARE\EMHA", writable: true))
            {
                if (software is null) { report("Registrierungsschluessel war nicht vorhanden."); return; }
                software.DeleteSubKeyTree("Collector", throwOnMissingSubKey: false);
            }

            // Den Elternschluessel nur, wenn er danach leer ist — ein anderes EMHA-Programm
            // koennte dort ebenfalls etwas ablegen.
            using (var software = hklm.OpenSubKey(@"SOFTWARE\EMHA"))
            {
                if (software is not null &&
                    software.SubKeyCount == 0 && software.ValueCount == 0)
                {
                    hklm.DeleteSubKey(@"SOFTWARE\EMHA", throwOnMissingSubKey: false);
                }
            }
            report("Registrierungseintraege entfernt.");
        }
        catch (Exception ex)
        {
            report($"Registrierungseintraege konnten nicht entfernt werden: {ex.Message}");
        }
    }

    // --- Credential -------------------------------------------------------------------------

    private static bool _guarded;

    public static void EnsureDataDir()
    {
        // Einmal je Prozess: einen vorab von jemand anderem angelegten Ordner nicht übernehmen
        // (DataDirGuard.cs). Scheitert das, wird hier bewusst nicht weitergearbeitet.
        if (!_guarded && IsElevated())
        {
            var note = DataDirGuard.Secure(Path.GetDirectoryName(DataDir)!, DataDir);
            _guarded = true;
            if (note.Length > 0) Log($"Datenordner: {note}");
        }
        Directory.CreateDirectory(DataDir);
        Directory.CreateDirectory(SpoolDir);

        // NUR mit erhöhten Rechten. Ein normaler Benutzer ist Eigentümer des eben angelegten
        // Ordners und darf dessen Rechte deshalb sehr wohl setzen — er würde sich damit aber
        // selbst aussperren und beim nächsten Schreibversuch an der eigenen Sperre scheitern.
        // Genau das ist beim ersten Test passiert. Im Normalbetrieb läuft der Collector als
        // SYSTEM über die geplante Aufgabe, dort greift die Einschränkung wie gedacht.
        if (IsElevated()) RestrictToAdminsAndSystem(DataDir);
    }

    public static bool IsElevated()
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }
        catch
        {
            return false;
        }
    }

    // Vererbung abschalten und nur SYSTEM + Administratoren eintragen. Ohne das erbt der Ordner
    // die Rechte von C:\ProgramData, wo "Benutzer" standardmäßig lesen dürfen.
    internal static void RestrictToAdminsAndSystem(string path)
    {
        try
        {
            var dir = new DirectoryInfo(path);
            var security = dir.GetAccessControl();
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);

            foreach (var sid in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
            {
                security.AddAccessRule(new FileSystemAccessRule(
                    new SecurityIdentifier(sid, null),
                    FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None,
                    AccessControlType.Allow));
            }

            dir.SetAccessControl(security);
        }
        catch
        {
            // Ohne Administratorrechte nicht möglich. Der DPAPI-Schutz greift trotzdem — die
            // Datei ist dann nur nicht zusätzlich durch die Zugriffsliste abgeschirmt.
        }
    }

    public static void SaveCredential(string credential) => WriteProtected(CredentialFile, credential);

    public static string LoadCredential() =>
        // Beschädigt, oder von einer anderen Maschine hierher kopiert: dann "kein Credential" —
        // der Collector registriert sich neu, statt mit einem unbrauchbaren Wert weiterzumachen.
        ReadProtected(CredentialFile);

    // --- Vorheriges Credential (2.7, Tiefen-Audit A8 P1-7/P1-8) --------------------------------
    //
    // Bei einer Rotation bleibt das abgelöste Credential 48 Stunden als Rückfall liegen — so lange
    // gilt es auch serverseitig. Wird der Server in der Zeit aus einer älteren Sicherung
    // zurückgespielt, kennt er nur das vorherige; der Dienst versucht es dann bei einem 401 genau
    // einmal damit (Core/AuthGuard.cs). DPAPI wie das Credential selbst.
    public static string PreviousCredentialFile => Path.Combine(DataDir, "credential.prev.bin");

    public static void RotateCredential(string fresh)
    {
        var current = LoadCredential();
        if (current.Length > 0 && current != fresh)
        {
            try { WriteProtected(PreviousCredentialFile, Core.AuthGuard.PackPrevious(current, DateTime.UtcNow)); }
            catch (Exception ex) { Log($"Vorheriges Credential nicht aufbewahrt (kein Rückfall möglich): {ex.Message}"); }
        }
        SaveCredential(fresh);
    }

    public static (string Credential, DateTime RetiredAtUtc)? LoadPreviousCredential() =>
        Core.AuthGuard.UnpackPrevious(ReadProtected(PreviousCredentialFile));

    // Rückfall übernehmen: das vorherige wird wieder das aktuelle, das abgelehnte fällt weg.
    public static bool RestorePreviousCredential()
    {
        var prev = LoadPreviousCredential();
        if (prev is null) return false;
        SaveCredential(prev.Value.Credential);
        ForgetPreviousCredential();
        return true;
    }

    public static void ForgetPreviousCredential()
    {
        try { if (File.Exists(PreviousCredentialFile)) File.Delete(PreviousCredentialFile); } catch { }
    }

    // Nach 48 h ist das vorherige auch serverseitig ungültig — dann nicht weiter aufbewahren.
    public static void ExpirePreviousCredential()
    {
        var prev = LoadPreviousCredential();
        if (prev is { } p && DateTime.UtcNow - p.RetiredAtUtc > Core.AuthGuard.PreviousValidFor) ForgetPreviousCredential();
    }

    private static void WriteProtected(string file, string text)
    {
        EnsureDataDir();
        var protectedBytes = ProtectedData.Protect(
            Encoding.UTF8.GetBytes(text), optionalEntropy: null, DataProtectionScope.LocalMachine);
        // Erst daneben schreiben, dann tauschen: ein Stromausfall mitten im Schreiben soll kein
        // halbes Credential hinterlassen.
        var tmp = file + ".tmp";
        File.WriteAllBytes(tmp, protectedBytes);
        File.Move(tmp, file, overwrite: true);
    }

    private static string ReadProtected(string file)
    {
        try
        {
            if (!File.Exists(file)) return "";
            var plain = ProtectedData.Unprotect(
                File.ReadAllBytes(file), optionalEntropy: null, DataProtectionScope.LocalMachine);
            return Encoding.UTF8.GetString(plain);
        }
        catch
        {
            return "";
        }
    }

    public static bool HasCredential() => LoadCredential().Length > 0;

    // --- Status fuer das Tray-Symbol ---------------------------------------------------------

    public static void WriteStatus(bool ok, string message)
    {
        try
        {
            EnsureDataDir();
            var json = System.Text.Json.JsonSerializer.Serialize(new CollectorStatus
            {
                Ok = ok,
                At = DateTime.UtcNow,
                Message = message.Length <= 200 ? message : message[..200],
            });
            File.WriteAllText(StatusFile, json, new UTF8Encoding(false));

            // Der Ordner selbst ist auf SYSTEM und Administratoren beschraenkt. Diese eine Datei
            // bekommt deshalb ausdruecklich Leserecht fuer alle Benutzer zurueck — sonst koennte
            // das Tray sie nicht oeffnen und waere dauerhaft grau.
            AllowEveryoneRead(StatusFile);
        }
        catch
        {
            // Status schreiben darf nie der Grund sein, warum ein Lauf scheitert.
        }
    }

    private static void AllowEveryoneRead(string path)
    {
        try
        {
            var file = new FileInfo(path);
            var security = file.GetAccessControl();
            security.AddAccessRule(new FileSystemAccessRule(
                new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null),
                FileSystemRights.Read,
                AccessControlType.Allow));
            file.SetAccessControl(security);
        }
        catch
        {
            // Ohne erhoehte Rechte nicht moeglich; dann erbt die Datei ohnehin die Ordnerrechte.
        }
    }

    public static CollectorStatus? ReadStatus()
    {
        try
        {
            if (!File.Exists(StatusFile)) return null;
            return System.Text.Json.JsonSerializer.Deserialize<CollectorStatus>(File.ReadAllText(StatusFile));
        }
        catch
        {
            return null;
        }
    }

    // --- Protokoll --------------------------------------------------------------------------
    //
    // Ein Lauf als geplante Aufgabe hat keine Konsole, auf der jemand mitliest. Ohne eine Spur auf
    // der Platte wäre "der Agent meldet sich nicht und keiner weiß warum" nicht zu beantworten.
    // Bewusst winzig gehalten und selbst begrenzt, damit daraus nie ein Plattenproblem wird.
    private static readonly object LogGate = new();

    public static void Log(string line)
    {
        // Seit 2.1 schreiben mehrere Spuren gleichzeitig (Heartbeat, Long-Poll, parallele
        // Werkzeug-Abfragen). Ohne Sperre verliert AppendAllText Zeilen an eine IOException.
        lock (LogGate) LogUnlocked(line);
    }

    private static void LogUnlocked(string line)
    {
        try
        {
            EnsureDataDir();
            var file = new FileInfo(LogFile);
            if (file.Exists && file.Length > 512 * 1024)
            {
                var old = LogFile + ".1";
                if (File.Exists(old)) File.Delete(old);
                File.Move(LogFile, old);
            }
            File.AppendAllText(LogFile, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {line}{Environment.NewLine}", Encoding.UTF8);
        }
        catch
        {
            // Protokollieren darf nie der Grund sein, warum ein Lauf scheitert.
        }
    }
}
