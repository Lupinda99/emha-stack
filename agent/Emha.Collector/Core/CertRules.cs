namespace Emha.Collector.Core;

// Zertifikate (Agent 2.9, Abgleich Nr. 15): erlaubte Speicher und die Auswahl für die Probe
// local_cert_expiry — plattformneutral, damit build.sh (Schritt 0) sie im Linux-Container prüft.
// Dieselbe Speicherliste steht in doku rmm/command-state.js (CERT_STORES).
internal static class CertRules
{
    public static readonly string[] Stores = { @"LocalMachine\My", @"LocalMachine\Root", @"LocalMachine\CA", @"LocalMachine\WebHosting" };

    // "LocalMachine\My" → Speichername "My". Alles andere (CurrentUser, unbekannte Namen) → null.
    public static string? StoreName(string? store)
    {
        if (store is null) return null;
        foreach (var s in Stores)
            if (string.Equals(s, store, StringComparison.Ordinal)) return s[(s.IndexOf('\\') + 1)..];
        return null;
    }

    public sealed record Cert(string Subject, string SimpleName, DateTime NotAfterUtc, IReadOnlyList<string> DnsNames);

    // Für die Probe: passende Zertifikate (Betreff oder DNS-Name enthält den Filter, ohne Groß/Klein), je
    // Betreff nur das neueste — ein erneuertes Zertifikat lässt den Vorgänger oft im Speicher liegen, der
    // darf keinen Alarm auslösen. Ergebnis: das am frühesten ablaufende dieser neuesten und ihre Anzahl.
    public static (Cert? Earliest, int Count) Earliest(IEnumerable<Cert> certs, string? subjectContains)
    {
        var filter = (subjectContains ?? "").Trim();
        var newest = certs
            .Where(c => filter.Length == 0
                || c.Subject.Contains(filter, StringComparison.OrdinalIgnoreCase)
                || c.DnsNames.Any(d => d.Contains(filter, StringComparison.OrdinalIgnoreCase)))
            .GroupBy(c => c.Subject, StringComparer.OrdinalIgnoreCase)
            .Select(g => g.OrderByDescending(c => c.NotAfterUtc).First())
            .ToList();
        return (newest.OrderBy(c => c.NotAfterUtc).FirstOrDefault(), newest.Count);
    }
}
