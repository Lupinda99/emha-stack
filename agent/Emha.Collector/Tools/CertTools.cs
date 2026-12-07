using System.Runtime.Versioning;
using System.Security.Cryptography.X509Certificates;
using Emha.Collector.Core;

namespace Emha.Collector.Tools;

// Zertifikate im Speicher des Geräts (Agent 2.9, Abgleich Nr. 15): CERT_LIST und die Probe local_cert_expiry.
// Nur lesend: der Speicher wird mit ReadOnly | OpenExistingOnly geöffnet; vom privaten Schlüssel wird nur
// gemeldet, OB es ihn gibt (HasPrivateKey) — er wird weder geöffnet noch exportiert.
[SupportedOSPlatform("windows")]
internal static class CertTools
{
    private const int MaxCerts = 1000;

    private static X509Certificate2Collection? Open(string store, out string error)
    {
        error = "";
        var name = CertRules.StoreName(store);
        if (name is null) { error = "Unzulässiger Zertifikatsspeicher"; return null; }
        try
        {
            using var s = new X509Store(name, StoreLocation.LocalMachine);
            s.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
            return s.Certificates;
        }
        catch (System.Security.Cryptography.CryptographicException)
        {
            error = $"Speicher {store} gibt es auf diesem Gerät nicht";
            return null;
        }
    }

    private static List<string> DnsNames(X509Certificate2 c)
    {
        var names = new List<string>();
        try
        {
            foreach (var ext in c.Extensions)
                if (ext is X509SubjectAlternativeNameExtension san)
                    names.AddRange(san.EnumerateDnsNames().Take(50));
        }
        catch { /* kaputte Erweiterung: ohne Namen */ }
        return names;
    }

    private static List<string> Purposes(X509Certificate2 c)
    {
        var list = new List<string>();
        foreach (var ext in c.Extensions)
            if (ext is X509EnhancedKeyUsageExtension eku)
                foreach (var oid in eku.EnhancedKeyUsages)
                    list.Add(oid.FriendlyName ?? oid.Value ?? "");
        return list.Where(x => x.Length > 0).ToList();
    }

    public static CommandRunner.Outcome List(string store)
    {
        var certs = Open(store, out var error);
        if (certs is null) return new(false, 2, error);
        var now = DateTime.UtcNow;
        try
        {
            var list = certs.Cast<X509Certificate2>().Take(MaxCerts).Select(c => new
            {
                subject = c.Subject,
                name = c.GetNameInfo(X509NameType.SimpleName, false),
                issuer = c.Issuer,
                friendlyName = c.FriendlyName,
                notBefore = c.NotBefore.ToUniversalTime().ToString("o"),
                notAfter = c.NotAfter.ToUniversalTime().ToString("o"),
                daysLeft = Math.Round((c.NotAfter.ToUniversalTime() - now).TotalDays, 1),
                thumbprint = c.Thumbprint,
                purposes = Purposes(c),
                dnsNames = DnsNames(c),
                hasPrivateKey = c.HasPrivateKey,
                selfSigned = string.Equals(c.Subject, c.Issuer, StringComparison.OrdinalIgnoreCase),
            }).OrderBy(c => c.notAfter, StringComparer.Ordinal).ToList();
            var expired = list.Count(c => c.daysLeft < 0);
            return new(true, 0, $"{list.Count} Zertifikate in {store}{(expired > 0 ? $", {expired} abgelaufen" : "")}{(certs.Count > MaxCerts ? $" (von {certs.Count})" : "")}",
                new { store, certs = list, truncated = certs.Count > MaxCerts });
        }
        finally
        {
            foreach (var c in certs) c.Dispose();
        }
    }

    // Probe: je Betreff das neueste passende Zertifikat, davon das am frühesten ablaufende.
    public static ProbeResult Probe(string store, string subjectContains)
    {
        if (subjectContains.Length > 100) return new ProbeResult { Error = "Filter zu lang" };
        var certs = Open(store, out var error);
        if (certs is null) return new ProbeResult { Error = error };
        try
        {
            var (earliest, count) = CertRules.Earliest(
                certs.Cast<X509Certificate2>().Select(c => new CertRules.Cert(c.Subject, c.GetNameInfo(X509NameType.SimpleName, false), c.NotAfter.ToUniversalTime(), DnsNames(c))),
                subjectContains);
            if (earliest is null) return new ProbeResult { N = 0 };
            return new ProbeResult
            {
                N = count,
                DaysLeft = Math.Round((earliest.NotAfterUtc - DateTime.UtcNow).TotalDays, 1),
                Last = earliest.SimpleName.Length <= 200 ? earliest.SimpleName : earliest.SimpleName[..199] + "…",
            };
        }
        finally
        {
            foreach (var c in certs) c.Dispose();
        }
    }
}
