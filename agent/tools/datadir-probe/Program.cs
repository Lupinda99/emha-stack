// Probe für DataDirGuard mit ERHÖHTEN Rechten (docs/betrieb/agent-sicherheit.md, Abschnitt Datenordner).
// Die Unit-Tests laufen unter Linux und ohne Administratorrechte — genau der Teil, der den Besitzer
// auf Administratoren setzt, lässt sich dort nicht ausführen. Diese Probe übersetzt dieselbe
// DataDirGuard.cs mit und spielt die Fälle in einem Wegwerf-Ordner unter C:\ProgramData durch
// (dort gelten dieselben geerbten Rechte wie für den echten Datenordner). Der echte Ordner
// C:\ProgramData\EMHA und ein laufender Agent werden nicht angefasst.
//
// Aufruf: probe.ps1 (fragt nach erhöhten Rechten, schreibt das Ergebnis in eine Textdatei).
using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;
using Emha.Collector;

var log = new List<string>();
var failed = 0;
void Check(bool ok, string what)
{
    log.Add((ok ? "OK    " : "FEHL  ") + what);
    if (!ok) failed++;
}

var resultFile = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "datadir-probe.txt");
var me = WindowsIdentity.GetCurrent();
var elevated = new WindowsPrincipal(me).IsInRole(WindowsBuiltInRole.Administrator);
var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "emha-datadir-probe-" + Guid.NewGuid().ToString("N")[..8]);
log.Add($"DataDirGuard-Probe {DateTime.Now:yyyy-MM-dd HH:mm:ss} auf {Environment.OSVersion.VersionString}, erhöht: {(elevated ? "ja" : "NEIN")}");
log.Add($"Wegwerf-Ordner: {root}");

int Finish()
{
    try { if (Directory.Exists(root)) Directory.Delete(root, recursive: true); }
    catch (Exception e) { log.Add("Hinweis: Wegwerf-Ordner nicht gelöscht: " + e.Message); }
    log.Add(failed == 0 && elevated ? "ERGEBNIS: BESTANDEN" : $"ERGEBNIS: NICHT BESTANDEN ({failed} Fehler)");
    File.WriteAllLines(resultFile, log);
    foreach (var line in log) Console.WriteLine(line);
    return failed == 0 && elevated ? 0 : 1;
}

if (!elevated)
{
    failed++;
    log.Add("FEHL  ohne erhöhte Rechte gestartet — über probe.ps1 aufrufen");
    return Finish();
}

SecurityIdentifier Owner(string path) => (SecurityIdentifier)new DirectoryInfo(path).GetAccessControl(AccessControlSections.Owner).GetOwner(typeof(SecurityIdentifier))!;
List<FileSystemAccessRule> Explicit(string path) => new DirectoryInfo(path).GetAccessControl(AccessControlSections.Access)
    .GetAccessRules(true, false, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>().ToList();
bool Protected(string path) => new DirectoryInfo(path).GetAccessControl(AccessControlSections.Access).AreAccessRulesProtected;
string Icacls(string path)
{
    var p = Process.Start(new ProcessStartInfo("icacls.exe", $"\"{path}\"") { RedirectStandardOutput = true, UseShellExecute = false })!;
    var text = p.StandardOutput.ReadToEnd();
    p.WaitForExit();
    return text.Trim();
}
var users = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);
var trusted = new[] { DataDirGuard.SystemSid, DataDirGuard.AdminsSid };

void CheckClean(string fall, string parent, string data)
{
    Check(Owner(data).Equals(DataDirGuard.AdminsSid), $"{fall}: Besitzer des Datenordners ist Administratoren");
    Check(Owner(parent).Equals(DataDirGuard.AdminsSid), $"{fall}: Besitzer des Elternordners ist Administratoren");
    Check(Protected(data) && Protected(parent), $"{fall}: Vererbung von C:\\ProgramData ist abgeschaltet");
    var rules = Explicit(data);
    Check(rules.Count == 2 && rules.All(r => r.AccessControlType == AccessControlType.Allow && trusted.Contains((SecurityIdentifier)r.IdentityReference) && r.FileSystemRights == FileSystemRights.FullControl),
        $"{fall}: Datenordner erlaubt nur SYSTEM und Administratoren (Vollzugriff)");
    var parentRules = Explicit(parent);
    var forUsers = parentRules.Where(r => r.IdentityReference.Equals(users)).ToList();
    Check(parentRules.Count == 3 && forUsers.Count == 1 && forUsers[0].FileSystemRights == FileSystemRights.ReadAndExecute && forUsers[0].InheritanceFlags == InheritanceFlags.None,
        $"{fall}: Elternordner für Benutzer nur lesbar, nicht vererbt");
    Check(!DataDirGuard.IsForeign(new DirectoryInfo(data).GetAccessControl(AccessControlSections.Owner | AccessControlSections.Access), trusted), $"{fall}: gilt danach nicht mehr als fremd");
}

try
{
    Directory.CreateDirectory(root);

    // Fall 1: nichts da (Erstinstallation).
    {
        var parent = Path.Combine(root, "f1", "EMHA");
        var data = Path.Combine(parent, "Collector");
        Directory.CreateDirectory(Path.Combine(root, "f1"));
        var note = DataDirGuard.Secure(parent, data);
        Check(note == "", $"Fall 1 (neu): keine Auffälligkeit gemeldet (»{note}«)");
        CheckClean("Fall 1 (neu)", parent, data);
    }

    // Fall 2: ein Benutzer hat den Ordner vorab angelegt (Besitzer + vererbbare Vollzugriffsregel)
    // und Dateien hineingelegt.
    {
        var parent = Path.Combine(root, "f2", "EMHA");
        var data = Path.Combine(parent, "Collector");
        Directory.CreateDirectory(data);
        var secret = new byte[] { 1, 2, 3, 4, 5, 6, 7, 8 };
        File.WriteAllBytes(Path.Combine(data, "credential.bin"), secret);
        File.WriteAllText(Path.Combine(data, "untergeschoben.ps1"), "Write-Host fremd");
        Directory.CreateDirectory(Path.Combine(data, "scripts"));
        var foreign = new DirectorySecurity();
        foreign.SetOwner(me.User!);
        foreign.AddAccessRule(new FileSystemAccessRule(me.User!, FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        new DirectoryInfo(data).SetAccessControl(foreign);
        Check(Owner(data).Equals(me.User), "Fall 2 (vorab angelegt): Ausgangslage — Besitzer ist der Benutzer");
        log.Add("        vorher:  " + Icacls(data).Replace("\n", "\n                 "));

        var note = DataDirGuard.Secure(parent, data);
        Check(note.Contains("neu angelegt"), $"Fall 2 (vorab angelegt): als fremd erkannt (»{note}«)");
        CheckClean("Fall 2 (vorab angelegt)", parent, data);
        var kept = Path.Combine(data, "credential.bin");
        Check(File.Exists(kept) && File.ReadAllBytes(kept).SequenceEqual(secret), "Fall 2 (vorab angelegt): Zugangsdatei ist mitgekommen");
        var fileSecurity = new FileInfo(kept).GetAccessControl(AccessControlSections.Owner | AccessControlSections.Access);
        var fileRules = fileSecurity.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>().ToList();
        Check(fileRules.Count > 0 && fileRules.All(r => trusted.Contains((SecurityIdentifier)r.IdentityReference)), "Fall 2 (vorab angelegt): Zugangsdatei nur für SYSTEM und Administratoren");
        Check(Directory.GetFileSystemEntries(data).Length == 1, "Fall 2 (vorab angelegt): untergeschobene Dateien sind weg");
        Check(Directory.GetDirectories(parent).Length == 1, "Fall 2 (vorab angelegt): kein beiseite geschobener Rest");
        log.Add("        nachher: " + Icacls(data).Replace("\n", "\n                 "));

        // Zweiter Lauf: nichts mehr zu tun, Datei bleibt.
        var again = DataDirGuard.Secure(parent, data);
        Check(again == "" && File.Exists(kept), $"Fall 2 (vorab angelegt): zweiter Lauf ändert nichts (»{again}«)");
    }

    // Fall 3: der Datenordner ist eine Verknüpfung auf einen Ordner des Benutzers.
    {
        var parent = Path.Combine(root, "f3", "EMHA");
        var data = Path.Combine(parent, "Collector");
        var target = Path.Combine(root, "f3", "ziel");
        Directory.CreateDirectory(parent);
        Directory.CreateDirectory(target);
        File.WriteAllText(Path.Combine(target, "bleibt.txt"), "Ziel der Verknüpfung");
        var mk = Process.Start(new ProcessStartInfo("cmd.exe", $"/c mklink /J \"{data}\" \"{target}\"") { RedirectStandardOutput = true, UseShellExecute = false })!;
        mk.WaitForExit();
        Check(new DirectoryInfo(data).Attributes.HasFlag(FileAttributes.ReparsePoint), "Fall 3 (Verknüpfung): Ausgangslage — Datenordner ist eine Junction");
        var note = DataDirGuard.Secure(parent, data);
        Check(note.Contains("Verknüpfung"), $"Fall 3 (Verknüpfung): gemeldet (»{note}«)");
        Check(!new DirectoryInfo(data).Attributes.HasFlag(FileAttributes.ReparsePoint), "Fall 3 (Verknüpfung): Datenordner ist jetzt ein echter Ordner");
        Check(File.Exists(Path.Combine(target, "bleibt.txt")) && Directory.GetFileSystemEntries(data).Length == 0, "Fall 3 (Verknüpfung): Ziel unangetastet, neuer Ordner leer");
        CheckClean("Fall 3 (Verknüpfung)", parent, data);
    }
}
catch (Exception e)
{
    failed++;
    log.Add("FEHL  Ausnahme: " + e);
}
return Finish();
