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
                return url.TrimEnd('/');
            }
            catch
            {
                return "";
            }
        }
    }

    public static string ReadEnrollmentToken()
    {
        try
        {
            using var key = OpenKey();
            return key?.GetValue(EnrollmentTokenValue)?.ToString()?.Trim() ?? "";
        }
        catch
        {
            return "";
        }
    }

    // Nach erfolgreicher Registrierung wird der Klartext-Token entfernt. Er wird nicht mehr
    // gebraucht (Masterplan Kap. 49), und jede Minute, die er länger lesbar in der Registry steht,
    // ist eine Minute, in der ihn jemand abschreiben kann.
    public static void ClearEnrollmentToken()
    {
        try
        {
            using var key = OpenKey(writable: true);
            if (key?.GetValue(EnrollmentTokenValue) is not null) key.DeleteValue(EnrollmentTokenValue, throwOnMissingValue: false);
        }
        catch
        {
            // Kein Schreibrecht auf die Registry — dann bleibt der Token stehen. Das ist
            // unschön, aber kein Grund, den erfolgreichen Lauf als Fehler zu werten.
        }
    }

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
            Directory.Delete(DataDir, recursive: true);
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

    public static void EnsureDataDir()
    {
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
    private static void RestrictToAdminsAndSystem(string path)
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

    public static void SaveCredential(string credential)
    {
        EnsureDataDir();
        var protectedBytes = ProtectedData.Protect(
            Encoding.UTF8.GetBytes(credential), optionalEntropy: null, DataProtectionScope.LocalMachine);
        File.WriteAllBytes(CredentialFile, protectedBytes);
    }

    public static string LoadCredential()
    {
        try
        {
            if (!File.Exists(CredentialFile)) return "";
            var plain = ProtectedData.Unprotect(
                File.ReadAllBytes(CredentialFile), optionalEntropy: null, DataProtectionScope.LocalMachine);
            return Encoding.UTF8.GetString(plain);
        }
        catch
        {
            // Beschädigt, oder von einer anderen Maschine hierher kopiert. In beiden Fällen ist
            // die richtige Antwort "es gibt kein Credential" — dann registriert sich der Collector
            // neu, statt mit einem unbrauchbaren Wert weiterzumachen.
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
    public static void Log(string line)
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
