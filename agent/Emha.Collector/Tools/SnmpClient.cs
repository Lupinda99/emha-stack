using System.Net;
using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json.Serialization;
using Emha.Collector.Core;

namespace Emha.Collector.Tools;

// SNMPv2c: GET und GETNEXT (für kleine Tabellen) über UDP. Kodierung und das misstrauische Lesen der Antworten
// stehen seit 2.9 in Core/SnmpWire.cs (plattformneutral getestet); hier nur Senden, Wiederholen, Zuordnen.
[SupportedOSPlatform("windows")]
internal sealed class SnmpClient : IDisposable, ISnmpQuery
{
    private readonly UdpClient _udp;
    private readonly IPEndPoint _target;
    private readonly byte[] _community;
    private int _requestId = Random.Shared.Next(1, int.MaxValue / 2);

    public SnmpClient(IPAddress ip, string community)
    {
        _udp = new UdpClient(ip.AddressFamily);
        _target = new IPEndPoint(ip, 161);
        _community = Encoding.ASCII.GetBytes(community);
    }

    public void Dispose() => _udp.Dispose();

    public async Task<List<SnmpWire.VarBind>> GetAsync(params string[] oids) => await RequestAsync(SnmpWire.GetRequest, oids);

    public async Task<List<SnmpWire.VarBind>> GetNextAsync(string oid) => await RequestAsync(SnmpWire.GetNextRequest, oid);

    // Eine Spalte einer Tabelle ablaufen: GETNEXT, solange die Antwort unter baseOid liegt.
    public async Task<List<SnmpWire.VarBind>> WalkAsync(string baseOid, int max = 128)
    {
        var rows = new List<SnmpWire.VarBind>();
        var current = baseOid;
        for (var i = 0; i < max; i++)
        {
            var r = await RequestAsync(SnmpWire.GetNextRequest, current);
            if (r.Count == 0) break;
            var vb = r[0];
            if (!vb.Oid.StartsWith(baseOid + ".", StringComparison.Ordinal) || vb.Value is null || vb.Oid == current) break;
            rows.Add(vb);
            current = vb.Oid;
        }
        return rows;
    }

    private async Task<List<SnmpWire.VarBind>> RequestAsync(byte pduType, params string[] oids)
    {
        var id = Interlocked.Increment(ref _requestId);
        var msg = SnmpWire.BuildRequest(pduType, id, _community, oids);
        // UDP geht verloren: bis zu drei Mal senden, jeweils 1,5 s auf die passende Antwort warten.
        Task<UdpReceiveResult>? pending = null;
        for (var send = 0; send < 3; send++)
        {
            await _udp.SendAsync(msg, msg.Length, _target);
            var deadline = DateTime.UtcNow.AddMilliseconds(1500);
            while (DateTime.UtcNow < deadline)
            {
                pending ??= _udp.ReceiveAsync();
                var left = deadline - DateTime.UtcNow;
                if (left <= TimeSpan.Zero || await Task.WhenAny(pending, Task.Delay(left)) != pending) break;
                var result = pending.Result;
                pending = null;
                if (!result.RemoteEndPoint.Address.Equals(_target.Address)) continue;   // fremder Absender
                var parsed = SnmpWire.Parse(result.Buffer, out var respId, out var error);
                if (respId != id) continue;   // verspätete Antwort auf eine frühere Anfrage
                if (error != 0) throw new InvalidOperationException($"SNMP-Fehler {error}");
                return parsed;
            }
        }
        throw new TimeoutException("Keine SNMP-Antwort");
    }
}

// Abfrage der eingerichteten SNMP-Ziele je nach Profil (generic, printer, ups, switch), dazu seit 2.9 die
// eigenen OIDs eines OID-Profils (Core/SnmpOidPoller.cs). Ziel nur private Adressen (Core/SnmpRules.cs IsPrivate).
[SupportedOSPlatform("windows")]
internal static class SnmpPoller
{
    public static List<SnmpResult> PollAll(List<Watch.SnmpTarget> targets)
    {
        var results = new System.Collections.Concurrent.ConcurrentBag<SnmpResult>();
        // Höchstens SnmpRules.Parallel Ziele gleichzeitig (Last im LAN, Review Nr. 5).
        var gate = new SemaphoreSlim(SnmpRules.Parallel);   // nicht entsorgen: nach Ablauf der 90 s laufen Aufgaben noch
        var tasks = targets.Select(t => Task.Run(async () =>
        {
            await gate.WaitAsync();
            try { results.Add(await PollAsync(t)); }
            finally { gate.Release(); }
        })).ToArray();
        Task.WaitAll(tasks, TimeSpan.FromSeconds(90));
        // Eigene OIDs: zusammen höchstens SnmpRules.MaxValuesPerPacket Werte (Größe des Messwertpakets).
        var list = results.OrderBy(r => r.Id).ToList();
        var caps = SnmpRules.CapTotal(list.Select(r => r.OidValues?.Count ?? 0).ToList());
        for (var i = 0; i < list.Count; i++)
            if (list[i].OidValues is { } v && v.Count > caps[i]) list[i].OidValues = v.Take(caps[i]).ToList();
        return list;
    }

    private static async Task<SnmpResult> PollAsync(Watch.SnmpTarget t)
    {
        var r = new SnmpResult { Id = t.Id };
        try
        {
            if (!IPAddress.TryParse(t.Host, out var ip))
            {
                var addrs = await Dns.GetHostAddressesAsync(t.Host);
                ip = SnmpRules.PickPrivate(addrs) ?? throw new InvalidOperationException(addrs.Length == 0 ? "Name nicht auflösbar" : "Name löst nicht auf eine private Adresse auf");
            }
            // Agent 2.9 (Abgleich Nr. 16): nur Geräte im eigenen, privaten Netz — keine Abfrage beliebiger Hosts.
            if (!SnmpRules.IsPrivate(ip)) throw new InvalidOperationException("Ziel ist keine private Adresse");
            using var c = new SnmpClient(ip, t.Community);
            var sys = await c.GetAsync("1.3.6.1.2.1.1.5.0", "1.3.6.1.2.1.1.3.0", "1.3.6.1.2.1.1.1.0");
            r.SysName = sys.FirstOrDefault(v => v.Oid == "1.3.6.1.2.1.1.5.0")?.Value as string ?? "";
            r.UptimeSec = sys.FirstOrDefault(v => v.Oid == "1.3.6.1.2.1.1.3.0")?.Value is long ticks ? ticks / 100 : null;
            r.SysDescr = Short(sys.FirstOrDefault(v => v.Oid == "1.3.6.1.2.1.1.1.0")?.Value as string ?? "");
            r.Ok = true;
            // Das Gerät antwortet — scheitert nur die Profilabfrage (eine Tabelle), bleibt es
            // "erreichbar"; der Fehler geht getrennt mit.
            try
            {
                switch (t.Profile)
                {
                    case "printer": await PrinterAsync(c, r); break;
                    case "ups": await UpsAsync(c, r); break;
                    case "switch": await SwitchAsync(c, r); break;
                }
            }
            catch (Exception ex) { r.ProfileError = Short(ex.Message); }
            // Eigene OIDs: wirft nicht, Fehler stehen je OID in der Liste.
            if (t.Oids.Count > 0)
                r.OidValues = (await SnmpOidPoller.CollectAsync(c, t.Oids, SnmpRules.OidBudget))
                    .Select(v => new SnmpOidValue { Q = v.Q, Oid = v.Oid, Type = v.Type, V = v.V }).ToList();
        }
        catch (Exception ex)
        {
            r.Ok = false;
            r.Error = Short(ex.Message);
        }
        return r;
    }

    // Printer-MIB: Verbrauchsmaterial (Toner, Trommel …) in Prozent.
    private static async Task PrinterAsync(SnmpClient c, SnmpResult r)
    {
        var names = await c.WalkAsync("1.3.6.1.2.1.43.11.1.1.6", 32);
        var max = await c.WalkAsync("1.3.6.1.2.1.43.11.1.1.8", 32);
        var level = await c.WalkAsync("1.3.6.1.2.1.43.11.1.1.9", 32);
        string Suffix(string oid, string baseOid) => oid[(baseOid.Length + 1)..];
        var maxBy = max.ToDictionary(v => Suffix(v.Oid, "1.3.6.1.2.1.43.11.1.1.8"), v => v.Value as long?);
        var levelBy = level.ToDictionary(v => Suffix(v.Oid, "1.3.6.1.2.1.43.11.1.1.9"), v => v.Value as long?);
        r.Supplies = new List<SnmpSupply>();
        foreach (var n in names)
        {
            var key = Suffix(n.Oid, "1.3.6.1.2.1.43.11.1.1.6");
            var m = maxBy.GetValueOrDefault(key);
            var l = levelBy.GetValueOrDefault(key);
            // -1 sonstiges, -2 unbekannt, -3 "noch etwas da" — kein Prozentwert.
            double? pct = m > 0 && l >= 0 ? Math.Round(100.0 * l.Value / m.Value, 0) : null;
            r.Supplies.Add(new SnmpSupply { Name = Short(n.Value as string ?? ""), Percent = pct });
        }
    }

    // RFC 1628 UPS-MIB, ersatzweise APC PowerNet-MIB.
    private static async Task UpsAsync(SnmpClient c, SnmpResult r)
    {
        var v = await c.GetAsync("1.3.6.1.2.1.33.1.2.1.0", "1.3.6.1.2.1.33.1.2.3.0", "1.3.6.1.2.1.33.1.2.4.0", "1.3.6.1.2.1.33.1.4.1.0");
        long? L(string oid) => v.FirstOrDefault(x => x.Oid == oid)?.Value as long?;
        var battery = L("1.3.6.1.2.1.33.1.2.1.0");
        var source = L("1.3.6.1.2.1.33.1.4.1.0");
        if (battery is not null || source is not null)
        {
            r.Ups = new SnmpUps
            {
                OnBattery = source == 5, BatteryLow = battery is 3 or 4,
                ChargePercent = L("1.3.6.1.2.1.33.1.2.4.0"), MinutesLeft = L("1.3.6.1.2.1.33.1.2.3.0"),
            };
            return;
        }
        var apc = await c.GetAsync("1.3.6.1.4.1.318.1.1.1.4.1.1.0", "1.3.6.1.4.1.318.1.1.1.2.2.1.0", "1.3.6.1.4.1.318.1.1.1.2.2.3.0", "1.3.6.1.4.1.318.1.1.1.2.1.1.0");
        long? A(string oid) => apc.FirstOrDefault(x => x.Oid == oid)?.Value as long?;
        var status = A("1.3.6.1.4.1.318.1.1.1.4.1.1.0");
        if (status is null) return;
        r.Ups = new SnmpUps
        {
            OnBattery = status == 3, BatteryLow = A("1.3.6.1.4.1.318.1.1.1.2.1.1.0") == 3,
            ChargePercent = A("1.3.6.1.4.1.318.1.1.1.2.2.1.0"),
            MinutesLeft = A("1.3.6.1.4.1.318.1.1.1.2.2.3.0") is long ticks ? ticks / 6000 : null,
        };
    }

    // IF-MIB: Ports mit Verwaltungs- und Betriebszustand (1 = up, 2 = down).
    private static async Task SwitchAsync(SnmpClient c, SnmpResult r)
    {
        var descr = await c.WalkAsync("1.3.6.1.2.1.2.2.1.2", 128);
        var admin = await c.WalkAsync("1.3.6.1.2.1.2.2.1.7", 128);
        var oper = await c.WalkAsync("1.3.6.1.2.1.2.2.1.8", 128);
        string Idx(string oid) => oid[(oid.LastIndexOf('.') + 1)..];
        var adminBy = admin.ToDictionary(v => Idx(v.Oid), v => v.Value as long?);
        var operBy = oper.ToDictionary(v => Idx(v.Oid), v => v.Value as long?);
        r.Interfaces = descr.Select(d => new SnmpInterface
        {
            Name = Short(d.Value as string ?? ""), AdminUp = adminBy.GetValueOrDefault(Idx(d.Oid)) == 1,
            OperUp = operBy.GetValueOrDefault(Idx(d.Oid)) == 1,
        }).ToList();
    }

    private static string Short(string s) => s.Length <= 200 ? s : s[..199] + "…";
}

public sealed class SnmpResult
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("profileError")] public string? ProfileError { get; set; }
    [JsonPropertyName("sysName")] public string SysName { get; set; } = "";
    [JsonPropertyName("sysDescr")] public string SysDescr { get; set; } = "";
    [JsonPropertyName("uptimeSec")] public long? UptimeSec { get; set; }
    [JsonPropertyName("supplies")] public List<SnmpSupply>? Supplies { get; set; }
    [JsonPropertyName("ups")] public SnmpUps? Ups { get; set; }
    [JsonPropertyName("interfaces")] public List<SnmpInterface>? Interfaces { get; set; }
    // Agent 2.9: Rohwerte der eigenen OIDs; geurteilt wird auf dem Server (doku rmm/snmp-oids.js).
    [JsonPropertyName("oidValues")] public List<SnmpOidValue>? OidValues { get; set; }
}

public sealed class SnmpOidValue
{
    [JsonPropertyName("q")] public string Q { get; set; } = "";
    [JsonPropertyName("oid")] public string Oid { get; set; } = "";
    [JsonPropertyName("type")] public string Type { get; set; } = "";
    [JsonPropertyName("v")] public object? V { get; set; }
}

public sealed class SnmpSupply
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("percent")] public double? Percent { get; set; }
}

public sealed class SnmpUps
{
    [JsonPropertyName("onBattery")] public bool OnBattery { get; set; }
    [JsonPropertyName("batteryLow")] public bool BatteryLow { get; set; }
    [JsonPropertyName("chargePercent")] public long? ChargePercent { get; set; }
    [JsonPropertyName("minutesLeft")] public long? MinutesLeft { get; set; }
}

public sealed class SnmpInterface
{
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("adminUp")] public bool AdminUp { get; set; }
    [JsonPropertyName("operUp")] public bool OperUp { get; set; }
}
