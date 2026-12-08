using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Emha.Collector.Core;

// Eigene SNMP-OIDs (Agent 2.9, RMM-Abgleich Nr. 16; Spec emha-plans/2026-12-08-spec-agent-snmp.md): der Server
// bestimmt Ziele und OIDs, der Agent fragt nur ab und hält harte Grenzen ein — unabhängig davon, was der Server
// schickt. Dieselbe OID-Regel steht in doku rmm/snmp-oids.js (oidValid); Fälle in doku/agent29-snmp.test.js
// und SnmpRulesTests.cs gleich halten.
internal static class SnmpRules
{
    public const int MaxOids = 24;          // OIDs je Ziel
    public const int MaxOidTargets = 10;    // Ziele mit eigenen OIDs je Agent (gleich mit doku LIMITS.maxOidTargets)
    public const int Parallel = 8;          // gleichzeitig abgefragte SNMP-Ziele
    public const int MaxWalkRows = 32;      // Zeilen je Walk
    public const int MaxValues = 256;       // Werte je Ziel insgesamt
    public const int GetBatch = 8;          // OIDs je GET-Paket
    public const int MaxText = 200;         // Zeichen je Textwert
    // Über alle Ziele eines Messwertpakets: doku nimmt höchstens 256 KB (agent-api.js MAX_METRICS_BYTES); 400 Werte
    // sind auch mit langen Texten unter ~120 KB.
    public const int MaxValuesPerPacket = 400;
    public static readonly TimeSpan OidBudget = TimeSpan.FromSeconds(20);

    public sealed record OidRequest(string Oid, bool Walk);

    private static readonly Regex OidRe = new(@"^1\.3\.6\.1(\.(0|[1-9][0-9]{0,9})){3,60}$", RegexOptions.CultureInvariant);

    public static bool OidValid(string? oid)
    {
        if (oid is null || !OidRe.IsMatch(oid)) return false;
        foreach (var a in oid.Split('.'))
            if (!ulong.TryParse(a, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var n) || n > uint.MaxValue) return false;
        return true;
    }

    // Instanz-OID einer Antwort liegt unter der angefragten (oder ist sie bei GET).
    public static bool Under(string instance, string requested) =>
        instance == requested || instance.StartsWith(requested + ".", StringComparison.Ordinal);

    // Ziel nur aus privaten IPv4-Netzen (RFC 1918): 10/8, 172.16/12, 192.168/16 — gleich mit doku snmp-oids.js
    // hostProblem. Kein Loopback, kein Internet (Spec), kein Link-Local 169.254/16 (169.254.169.254 = Metadatendienst
    // virtueller Maschinen), keine Endung .0/.255 (Netz-/Broadcast-Adresse in /24-Netzen), kein IPv6 (noch nicht
    // unterstützt; Review 12-08 Nr. 4 und 7).
    public static bool IsPrivate(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (ip.AddressFamily != AddressFamily.InterNetwork) return false;
        var b = ip.GetAddressBytes();
        if (b[3] is 0 or 255) return false;
        return b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168);
    }

    // Erste private Adresse einer Namensauflösung, sonst null.
    public static IPAddress? PickPrivate(IEnumerable<IPAddress> addresses) =>
        addresses.Select(a => a.IsIPv4MappedToIPv6 ? a.MapToIPv4() : a).FirstOrDefault(IsPrivate);

    // OIDs numerisch vergleichen (Walk muss streng aufsteigen, Review Nr. 3); "1.3.6.1.10" > "1.3.6.1.9".
    public static int CompareOid(string a, string b)
    {
        var x = a.Split('.');
        var y = b.Split('.');
        for (var i = 0; i < Math.Min(x.Length, y.Length); i++)
        {
            ulong.TryParse(x[i], out var u);
            ulong.TryParse(y[i], out var v);
            if (u != v) return u.CompareTo(v);
        }
        return x.Length.CompareTo(y.Length);
    }

    // Text aus einer Antwort: ohne Steuerzeichen, höchstens 200 Zeichen.
    public static string CleanText(string? s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(Math.Min(s.Length, MaxText));
        foreach (var c in s)
        {
            if (char.IsControl(c)) continue;
            sb.Append(c);
            if (sb.Length >= MaxText) break;
        }
        if (sb.Length > 0 && char.IsHighSurrogate(sb[^1])) sb.Length--;
        return sb.ToString();
    }

    // "oids" eines SNMP-Ziels aus dem Heartbeat: nur gültige, ohne Doppel, höchstens 24. oidTargets zählt die Ziele
    // mit OIDs über einen Heartbeat; ab MaxOidTargets bekommt ein Ziel keine mehr — die Grenze des Servers hält der
    // Agent selbst ein (Review Nr. 5).
    public static List<OidRequest> ReadOids(JsonElement target, ref int oidTargets)
    {
        var list = ReadOids(target);
        if (list.Count == 0) return list;
        if (oidTargets >= MaxOidTargets) return new List<OidRequest>();
        oidTargets++;
        return list;
    }

    public static List<OidRequest> ReadOids(JsonElement target)
    {
        var list = new List<OidRequest>();
        if (target.ValueKind != JsonValueKind.Object || !target.TryGetProperty("oids", out var arr) || arr.ValueKind != JsonValueKind.Array) return list;
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var e in arr.EnumerateArray())
        {
            if (list.Count >= MaxOids) break;
            if (e.ValueKind != JsonValueKind.Object) continue;
            var oid = e.TryGetProperty("oid", out var o) && o.ValueKind == JsonValueKind.String ? o.GetString() : null;
            if (!OidValid(oid) || !seen.Add(oid!)) continue;
            var walk = e.TryGetProperty("walk", out var w) && w.ValueKind == JsonValueKind.True;
            list.Add(new OidRequest(oid!, walk));
        }
        return list;
    }

    // Wert für die Antwort: Zahl, Text oder null; Typname aus dem BER-Tag.
    public static OidValue ToValue(string requested, SnmpWire.VarBind vb)
    {
        var type = SnmpWire.TypeName(vb.Tag);
        object? v = vb.Value switch
        {
            long n => n,
            string s => CleanText(s),
            _ => null,
        };
        if (v is null) type = "none";
        return new OidValue(requested, vb.Oid, type, v);
    }

    public static OidValue Error(string requested, string text) => new(requested, requested, "error", CleanText(text).Length > 60 ? CleanText(text)[..60] : CleanText(text));

    // Neue Längen je Ziel (in der gegebenen Reihenfolge), damit zusammen höchstens max Werte mitgehen.
    public static int[] CapTotal(IReadOnlyList<int> counts, int max = MaxValuesPerPacket)
    {
        var left = max;
        var outp = new int[counts.Count];
        for (var i = 0; i < counts.Count; i++)
        {
            outp[i] = Math.Max(0, Math.Min(counts[i], left));
            left -= outp[i];
        }
        return outp;
    }

    public sealed record OidValue(string Q, string Oid, string Type, object? V);
}
