using System.Text.Json;

namespace Emha.Collector;

// Was der Server beobachtet haben will (Heartbeat-Antwort "watch"):
//   services/processes  Checks service_running/process_running
//   probes              Checks, die der Agent selbst ausführt: Ereignisanzeige, Ping, Port, HTTP,
//                       Zertifikat (seit 2.6). Jede Probe hat einen Schlüssel, unter dem das Ergebnis
//                       zurückgeht; urteilen tut der Server.
//   snmp                SNMP-Ziele, die dieser Agent als Standort-Poller abfragt (seit 2.6); seit 2.9 je
//                       Ziel optional "oids" (eigene OIDs eines OID-Profils, Core/SnmpRules.ReadOids)
// Nur im Speicher: nach einem Neustart kommt die Liste mit dem ersten Heartbeat wieder, und bis
// dahin fehlt in einem Messwertpaket eben die Beobachtung.
internal static class Watch
{
    internal sealed record Probe(string Key, string Type, JsonElement Params);
    internal sealed record SnmpTarget(int Id, string Host, string Community, string Profile, List<Core.SnmpRules.OidRequest> Oids);

    private static readonly object Gate = new();
    private static List<string> _services = new();
    private static List<string> _processes = new();
    private static List<Probe> _probes = new();
    private static List<SnmpTarget> _snmp = new();

    public static void Apply(JsonElement watch)
    {
        var services = Read(watch, "services");
        var processes = Read(watch, "processes");
        var probes = ReadProbes(watch);
        var snmp = ReadSnmp(watch);
        lock (Gate)
        {
            _services = services;
            _processes = processes;
            _probes = probes;
            _snmp = snmp;
        }
    }

    public static (List<string> Services, List<string> Processes) Current()
    {
        lock (Gate) return (_services.ToList(), _processes.ToList());
    }

    public static List<Probe> Probes()
    {
        lock (Gate) return _probes.ToList();
    }

    public static List<SnmpTarget> Snmp()
    {
        lock (Gate) return _snmp.ToList();
    }

    private static List<string> Read(JsonElement obj, string name)
    {
        var list = new List<string>();
        if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty(name, out var arr) || arr.ValueKind != JsonValueKind.Array) return list;
        foreach (var e in arr.EnumerateArray())
        {
            var s = e.ValueKind == JsonValueKind.String ? e.GetString() ?? "" : "";
            // Dieselbe Namensregel wie für Dienste im Befehlskatalog; Prozessnamen dürfen zusätzlich
            // Leerzeichen enthalten. Mehr als 50 je Art braucht kein Check.
            if (s.Length is > 0 and <= 100 && s.IndexOfAny(new[] { '\\', '/', '"', '\0' }) < 0) list.Add(s);
            if (list.Count >= 50) break;
        }
        return list;
    }

    private static List<Probe> ReadProbes(JsonElement obj)
    {
        var list = new List<Probe>();
        if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty("probes", out var arr) || arr.ValueKind != JsonValueKind.Array) return list;
        foreach (var e in arr.EnumerateArray())
        {
            if (e.ValueKind != JsonValueKind.Object) continue;
            var key = e.TryGetProperty("key", out var k) && k.ValueKind == JsonValueKind.String ? k.GetString() ?? "" : "";
            var type = e.TryGetProperty("type", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() ?? "" : "";
            if (!System.Text.RegularExpressions.Regex.IsMatch(key, "^[0-9a-f]{16}$") || type.Length is 0 or > 40) continue;
            var pars = e.TryGetProperty("params", out var p) && p.ValueKind == JsonValueKind.Object ? p.Clone() : default;
            list.Add(new Probe(key, type, pars));
            if (list.Count >= 50) break;
        }
        return list;
    }

    private static List<SnmpTarget> ReadSnmp(JsonElement obj)
    {
        var list = new List<SnmpTarget>();
        var oidTargets = 0;
        if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty("snmp", out var arr) || arr.ValueKind != JsonValueKind.Array) return list;
        foreach (var e in arr.EnumerateArray())
        {
            if (e.ValueKind != JsonValueKind.Object) continue;
            var id = e.TryGetProperty("id", out var i) && i.TryGetInt32(out var n) ? n : 0;
            // Typen prüfen statt GetString() blind (warf bei Zahl/Objekt und ließ den ganzen Heartbeat-Teil fallen).
            var host = e.TryGetProperty("host", out var h) && h.ValueKind == JsonValueKind.String ? h.GetString() ?? "" : "";
            var community = e.TryGetProperty("community", out var c) && c.ValueKind == JsonValueKind.String ? c.GetString() ?? "" : "";
            var profile = e.TryGetProperty("profile", out var pr) && pr.ValueKind == JsonValueKind.String ? pr.GetString() ?? "generic" : "generic";
            if (id <= 0 || host.Length is 0 or > 253 || community.Length is 0 or > 64) continue;
            list.Add(new SnmpTarget(id, host, community, profile, Core.SnmpRules.ReadOids(e, ref oidTargets)));
            if (list.Count >= 100) break;
        }
        return list;
    }
}
