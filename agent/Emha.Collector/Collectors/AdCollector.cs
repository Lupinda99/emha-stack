using System.DirectoryServices;
using System.Runtime.Versioning;
using Emha.Collector.Model;

namespace Emha.Collector.Collectors;

// Benutzer und Computer aus dem Active Directory — über LDAP, nicht über das PowerShell-AD-Modul.
//
// Das ist der wichtigste Unterschied zum bisherigen Skript: Get-ADUser/Get-ADComputer setzen RSAT
// bzw. die AD-PowerShell-Tools auf dem Zielsystem voraus. Fehlen die, liefert das Skript stillschwei-
// gend keine Benutzer und keine Computer — genau eine der Ursachen für "Daten unvollständig".
// LDAP kann jedes domänengebundene Windows ohne Zusatzinstallation, und ein Domain Controller
// sowieso.
//
// Gelesen werden ausschließlich beschreibende Attribute. Keine Passwörter, keine Hashes, keine
// Kerberos-Secrets, keine privaten Schlüssel (Masterplan Kap. 11).
[SupportedOSPlatform("windows")]
internal static class AdCollector
{
    private const int PageSize = 1000;

    public static bool IsDomainJoined(ServerInfo server) => !string.IsNullOrWhiteSpace(server.Domain);

    public static (int users, int computers) Collect(ExportRoot export)
    {
        using var root = new DirectoryEntry("LDAP://RootDSE");
        var baseDn = root.Properties["defaultNamingContext"]?.Value?.ToString();
        if (string.IsNullOrWhiteSpace(baseDn)) throw new InvalidOperationException("defaultNamingContext nicht lesbar");

        using var domain = new DirectoryEntry($"LDAP://{baseDn}");

        var adminDns = ReadDomainAdminDns(domain, baseDn);
        var users = CollectUsers(domain, adminDns);
        var computers = CollectComputers(domain);

        export.Users.AddRange(users);
        export.Computers.AddRange(computers);

        // Ein Name genügt: doku trägt ihn als Vorschlag in "Domänen-Admin" der Netzwerkübersicht
        // ein. Das eingebaute Administrator-Konto ist dabei die schlechteste Antwort — gesucht ist
        // das Konto, mit dem tatsächlich gearbeitet wird.
        var namedAdmin = users.FirstOrDefault(u => u.IsAdmin && !u.Username.Equals("Administrator", StringComparison.OrdinalIgnoreCase))
                         ?? users.FirstOrDefault(u => u.IsAdmin);
        if (namedAdmin is not null) export.Network.DomainAdmin = namedAdmin.Username;

        // Die eigene ObjectGUID des Systems: das stärkste Identitätssignal für einen
        // domänengebundenen Rechner, weil es Umbenennung und Hardwaretausch gleichzeitig übersteht.
        var self = computers.FirstOrDefault(c => c.Name.Equals(export.Server.Hostname, StringComparison.OrdinalIgnoreCase));
        if (self is not null) export.Server.AdObjectGuid = self.AdObjectGuid;

        return (users.Count, computers.Count);
    }

    private static List<UserInfo> CollectUsers(DirectoryEntry domain, HashSet<string> adminDns)
    {
        using var searcher = new DirectorySearcher(domain)
        {
            // objectCategory=person schließt Computerkonten aus, die formal ebenfalls
            // objectClass=user tragen. Ohne den Zusatz landet jeder Rechner in der Benutzerliste.
            Filter = "(&(objectCategory=person)(objectClass=user))",
            PageSize = PageSize,
            SizeLimit = 0,
        };
        foreach (var p in new[] { "sAMAccountName", "displayName", "mail", "title", "department", "userAccountControl", "lastLogonTimestamp", "distinguishedName", "objectGUID" })
            searcher.PropertiesToLoad.Add(p);

        var list = new List<UserInfo>();
        using var results = searcher.FindAll();
        foreach (SearchResult r in results)
        {
            var sam = Get(r, "sAMAccountName");
            if (string.IsNullOrWhiteSpace(sam)) continue;
            // krbtgt und die Vertrauenskonten (Name endet auf $) sind Infrastruktur, keine Menschen.
            if (sam.EndsWith("$", StringComparison.Ordinal)) continue;
            if (sam.Equals("krbtgt", StringComparison.OrdinalIgnoreCase)) continue;
            if (sam.StartsWith("HealthMailbox", StringComparison.OrdinalIgnoreCase)) continue;

            var dn = Get(r, "distinguishedName");
            list.Add(new UserInfo
            {
                Username = sam,
                DisplayName = Get(r, "displayName"),
                Email = Get(r, "mail"),
                Title = Get(r, "title"),
                Department = Get(r, "department"),
                Enabled = !IsDisabled(r),
                LastLogon = FileTimeToIso(GetLong(r, "lastLogonTimestamp")),
                IsAdmin = dn.Length > 0 && adminDns.Contains(dn),
            });
        }
        return list;
    }

    private static List<ComputerInfo> CollectComputers(DirectoryEntry domain)
    {
        using var searcher = new DirectorySearcher(domain)
        {
            Filter = "(objectCategory=computer)",
            PageSize = PageSize,
            SizeLimit = 0,
        };
        foreach (var p in new[] { "name", "dNSHostName", "operatingSystem", "operatingSystemVersion", "description", "userAccountControl", "lastLogonTimestamp", "objectGUID" })
            searcher.PropertiesToLoad.Add(p);

        var list = new List<ComputerInfo>();
        using var results = searcher.FindAll();
        foreach (SearchResult r in results)
        {
            var name = Get(r, "name");
            if (string.IsNullOrWhiteSpace(name)) continue;

            var os = Get(r, "operatingSystem");
            var osVer = Get(r, "operatingSystemVersion");
            list.Add(new ComputerInfo
            {
                Name = name,
                // Keine IP: das AD kennt keine. Die kommt aus DNS, DHCP oder dem Netzwerk-Scan und
                // wird beim Zusammenführen der Quellen ergänzt (mergeDeviceSources).
                IpAddress = "",
                Os = string.Join(" ", new[] { os, osVer }.Where(x => !string.IsNullOrWhiteSpace(x))),
                Description = Get(r, "description"),
                Enabled = !IsDisabled(r),
                LastLogon = FileTimeToIso(GetLong(r, "lastLogonTimestamp")),
                AdObjectGuid = GetGuid(r, "objectGUID"),
            });
        }
        return list;
    }

    // Die Gruppe wird über ihre bekannte RID 512 gesucht, nicht über den Namen: in einem deutschen
    // AD heißt sie "Domänen-Admins", in einem englischen "Domain Admins", und beides fest zu
    // verdrahten geht bei der nächsten Sprache schief. Die RID ist sprachunabhängig.
    private static HashSet<string> ReadDomainAdminDns(DirectoryEntry domain, string baseDn)
    {
        var result = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            if (domain.Properties["objectSid"]?.Value is not byte[] domainSid || domainSid.Length < 4) return result;

            // Domänen-SID + RID 512 (little endian) ergibt die SID der Domänen-Admins.
            var groupSid = new byte[domainSid.Length];
            Array.Copy(domainSid, groupSid, domainSid.Length);
            BitConverter.GetBytes(512u).CopyTo(groupSid, groupSid.Length - 4);

            var escaped = string.Concat(groupSid.Select(b => "\\" + b.ToString("X2")));
            using var searcher = new DirectorySearcher(domain)
            {
                Filter = $"(objectSid={escaped})",
                PageSize = PageSize,
            };
            searcher.PropertiesToLoad.Add("member");

            var found = searcher.FindOne();
            if (found is null) return result;

            foreach (var m in found.Properties["member"])
            {
                var dn = m?.ToString();
                if (!string.IsNullOrWhiteSpace(dn)) result.Add(dn);
            }
        }
        catch
        {
            // Ohne diese Information fehlt nur die Admin-Markierung — kein Grund, den ganzen Lauf
            // scheitern zu lassen.
        }
        return result;
    }

    private static bool IsDisabled(SearchResult r)
    {
        var uac = GetLong(r, "userAccountControl");
        return uac.HasValue && (uac.Value & 0x2) != 0;   // ACCOUNTDISABLE
    }

    private static string Get(SearchResult r, string name)
    {
        var values = r.Properties[name];
        return values.Count > 0 ? values[0]?.ToString()?.Trim() ?? "" : "";
    }

    private static long? GetLong(SearchResult r, string name)
    {
        var values = r.Properties[name];
        if (values.Count == 0) return null;
        try
        {
            return Convert.ToInt64(values[0]);
        }
        catch
        {
            return null;
        }
    }

    private static string GetGuid(SearchResult r, string name)
    {
        var values = r.Properties[name];
        if (values.Count == 0) return "";
        return values[0] is byte[] bytes && bytes.Length == 16 ? new Guid(bytes).ToString() : "";
    }

    // lastLogonTimestamp statt lastLogon: lastLogon wird nicht zwischen Domain Controllern
    // repliziert, ist auf einem beliebigen DC also meist 0. lastLogonTimestamp wird repliziert,
    // dafür nur etwa alle 14 Tage aktualisiert — für die Frage "ist dieses Konto eine
    // Karteileiche?" völlig ausreichend.
    private static string? FileTimeToIso(long? fileTime)
    {
        if (!fileTime.HasValue || fileTime.Value <= 0) return null;
        try
        {
            return DateTime.FromFileTimeUtc(fileTime.Value).ToString("o");
        }
        catch
        {
            return null;
        }
    }
}
