using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;

namespace Emha.Collector;

// Der Datenordner gehört dem Agenten — auch wenn ihn jemand vorher angelegt hat.
//
// C:\ProgramData erlaubt jedem Benutzer, Unterordner anzulegen; er wird deren Besitzer mit
// Vollzugriff. Wer VOR der (Neu-)Installation EMHA\Collector anlegt und sich eine vererbbare
// Regel einträgt, las bis 2.9 danach die Zugangsdatei mit und konnte Skripte und Update-Pakete
// zwischen Prüfung und Ausführung austauschen — sie laufen als SYSTEM (Audit-Nachprüfung
// 2026-12-02, D1). Das bloße Ergänzen von Regeln (Config.RestrictToAdminsAndSystem) entfernt
// weder den fremden Besitzer noch dessen ausdrückliche Regeln.
//
// Deshalb, einmal je Prozess und nur mit erhöhten Rechten:
//   - Ist ein Ordner eine Verknüpfung (Junction, Symlink), wird die Verknüpfung entfernt.
//   - Hat der Datenordner einen fremden Besitzer oder ausdrückliche Regeln für andere als SYSTEM
//     und Administratoren, wird er beiseite geschoben und neu angelegt; nur die Zugangsdatei zieht
//     als NEUE Datei um (ein offenes Handle auf die alte nützt dann nichts mehr).
//   - Danach bekommen Elternordner und Datenordner eine frische Zugriffsliste samt Besitzer.
// Scheitert das Beiseiteschieben (jemand hält den Ordner fest), bricht der Aufrufer ab, statt in
// einem fremden Ordner weiterzuarbeiten.
[SupportedOSPlatform("windows")]
internal static class DataDirGuard
{
    internal static readonly SecurityIdentifier SystemSid = new(WellKnownSidType.LocalSystemSid, null);
    internal static readonly SecurityIdentifier AdminsSid = new(WellKnownSidType.BuiltinAdministratorsSid, null);
    private static readonly SecurityIdentifier UsersSid = new(WellKnownSidType.BuiltinUsersSid, null);

    // Dateien, die aus einem beiseite geschobenen Ordner mitkommen. Alles andere (Skripte, Pakete,
    // Warteschlange, Protokoll) entsteht neu.
    private static readonly string[] Keep = { "credential.bin" };

    // Liefert, was getan wurde (fürs Protokoll); leer = nichts Auffälliges.
    // owner/trusted (wer Vollzugriff bekommt) sind nur für Tests anders als Administratoren bzw.
    // SYSTEM + Administratoren.
    internal static string Secure(string parent, string dataDir, SecurityIdentifier? owner = null, SecurityIdentifier[]? trusted = null)
    {
        owner ??= AdminsSid;
        trusted ??= new[] { SystemSid, AdminsSid };
        var notes = new List<string>();

        foreach (var path in new[] { parent, dataDir })
        {
            var info = new DirectoryInfo(path);
            if (info.Exists && info.Attributes.HasFlag(FileAttributes.ReparsePoint))
            {
                info.Delete();   // entfernt nur die Verknüpfung, nicht ihr Ziel
                notes.Add($"Verknüpfung {info.Name} entfernt");
            }
        }

        var data = new DirectoryInfo(dataDir);
        if (data.Exists && IsForeign(data.GetAccessControl(AccessControlSections.Owner | AccessControlSections.Access), trusted))
        {
            var aside = dataDir + ".fremd-" + DateTime.UtcNow.ToString("yyyyMMddHHmmss");
            Directory.Move(dataDir, aside);
            Directory.CreateDirectory(parent);
            Apply(new DirectoryInfo(parent), owner, trusted, usersMayRead: true);
            Directory.CreateDirectory(dataDir);
            Apply(new DirectoryInfo(dataDir), owner, trusted, usersMayRead: false);
            foreach (var name in Keep)
            {
                var from = Path.Combine(aside, name);
                var fromInfo = new FileInfo(from);
                if (!fromInfo.Exists || fromInfo.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
                File.WriteAllBytes(Path.Combine(dataDir, name), File.ReadAllBytes(from));
            }
            try { Directory.Delete(aside, recursive: true); }
            catch { try { Apply(new DirectoryInfo(aside), owner, trusted, usersMayRead: false); } catch { } }
            notes.Add("Datenordner hatte fremde Rechte — neu angelegt");
            return string.Join("; ", notes);
        }

        Directory.CreateDirectory(parent);
        Apply(new DirectoryInfo(parent), owner, trusted, usersMayRead: true);
        Directory.CreateDirectory(dataDir);
        Apply(new DirectoryInfo(dataDir), owner, trusted, usersMayRead: false);
        return string.Join("; ", notes);
    }

    // Fremd = Besitzer nicht vertraut, oder eine ausdrückliche (nicht geerbte) Erlaubnis für
    // jemand anderen.
    internal static bool IsForeign(DirectorySecurity security, SecurityIdentifier[] trusted)
    {
        if (security.GetOwner(typeof(SecurityIdentifier)) is not SecurityIdentifier o || !trusted.Contains(o)) return true;
        foreach (FileSystemAccessRule rule in security.GetAccessRules(includeExplicit: true, includeInherited: false, typeof(SecurityIdentifier)))
        {
            if (rule.AccessControlType != AccessControlType.Allow) continue;
            if (rule.IdentityReference is not SecurityIdentifier sid || !trusted.Contains(sid)) return true;
        }
        return false;
    }

    // Frische Zugriffsliste statt Ergänzen: Besitzer gesetzt, Vererbung von oben aus, nur SYSTEM
    // und Administratoren mit Vollzugriff. Der Elternordner EMHA bleibt für Benutzer lesbar
    // (durchqueren), aber nicht beschreibbar.
    internal static void Apply(DirectoryInfo dir, SecurityIdentifier owner, SecurityIdentifier[] trusted, bool usersMayRead)
    {
        const InheritanceFlags inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        var security = new DirectorySecurity();
        security.SetOwner(owner);
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        foreach (var sid in trusted)
            security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        if (usersMayRead)
            security.AddAccessRule(new FileSystemAccessRule(UsersSid, FileSystemRights.ReadAndExecute, InheritanceFlags.None, PropagationFlags.None, AccessControlType.Allow));
        dir.SetAccessControl(security);
    }
}
