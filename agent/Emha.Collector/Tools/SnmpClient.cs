using System.Net;
using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json.Serialization;

namespace Emha.Collector.Tools;

// SNMPv2c: GET und GETNEXT (für kleine Tabellen), eigene BER-Kodierung ohne Fremdpaket (seit 2.6).
// Antworten kommen von Geräten im LAN und werden deshalb misstrauisch gelesen: jede Länge wird gegen
// den Rest des Pakets geprüft, Rekursion und Tabellenlänge sind begrenzt (Review 2026-09-23).
[SupportedOSPlatform("windows")]
internal sealed class SnmpClient : IDisposable
{
    private readonly UdpClient _udp = new();
    private readonly IPEndPoint _target;
    private readonly byte[] _community;
    private int _requestId = Random.Shared.Next(1, int.MaxValue / 2);

    public SnmpClient(IPAddress ip, string community)
    {
        _target = new IPEndPoint(ip, 161);
        _community = Encoding.ASCII.GetBytes(community);
    }

    public void Dispose() => _udp.Dispose();

    public sealed record VarBind(string Oid, object? Value);

    public async Task<List<VarBind>> GetAsync(params string[] oids) => await RequestAsync(0xA0, oids);

    // Eine Spalte einer Tabelle ablaufen: GETNEXT, solange die Antwort unter baseOid liegt.
    public async Task<List<VarBind>> WalkAsync(string baseOid, int max = 128)
    {
        var rows = new List<VarBind>();
        var current = baseOid;
        for (var i = 0; i < max; i++)
        {
            var r = await RequestAsync(0xA1, current);
            if (r.Count == 0) break;
            var vb = r[0];
            if (!vb.Oid.StartsWith(baseOid + ".", StringComparison.Ordinal) || vb.Value is null) break;
            rows.Add(vb);
            current = vb.Oid;
        }
        return rows;
    }

    private async Task<List<VarBind>> RequestAsync(byte pduType, params string[] oids)
    {
        var id = Interlocked.Increment(ref _requestId);
        var binds = oids.SelectMany(o => Tlv(0x30, Tlv(0x06, EncodeOid(o)).Concat(new byte[] { 0x05, 0x00 }).ToArray())).ToArray();
        var pdu = Tlv(pduType, Tlv(0x02, EncodeInt(id)).Concat(Tlv(0x02, new byte[] { 0 })).Concat(Tlv(0x02, new byte[] { 0 })).Concat(Tlv(0x30, binds)).ToArray());
        var msg = Tlv(0x30, Tlv(0x02, new byte[] { 1 }).Concat(Tlv(0x04, _community)).Concat(pdu).ToArray());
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
                var data = pending.Result.Buffer;
                pending = null;
                var parsed = Parse(data, out var respId, out var error);
                if (respId != id) continue;   // verspätete Antwort auf eine frühere Anfrage
                if (error != 0) throw new InvalidOperationException($"SNMP-Fehler {error}");
                return parsed;
            }
        }
        throw new TimeoutException("Keine SNMP-Antwort");
    }

    // --- Kodierung --------------------------------------------------------------------------------

    private static byte[] Tlv(byte tag, byte[] v)
    {
        byte[] len = v.Length < 128 ? new[] { (byte)v.Length }
            : v.Length < 256 ? new byte[] { 0x81, (byte)v.Length }
            : new byte[] { 0x82, (byte)(v.Length >> 8), (byte)v.Length };
        return new[] { tag }.Concat(len).Concat(v).ToArray();
    }

    private static byte[] EncodeInt(int v)
    {
        var b = BitConverter.GetBytes(v);
        if (BitConverter.IsLittleEndian) Array.Reverse(b);
        var skip = 0;
        while (skip < 3 && b[skip] == 0 && (b[skip + 1] & 0x80) == 0) skip++;
        return b[skip..];
    }

    private static byte[] EncodeOid(string oid)
    {
        var parts = oid.Trim('.').Split('.').Select(uint.Parse).ToArray();
        if (parts.Length < 2) throw new ArgumentException("OID zu kurz");
        var outBytes = new List<byte> { (byte)(parts[0] * 40 + parts[1]) };
        foreach (var p in parts.Skip(2))
        {
            var stack = new Stack<byte>();
            var v = p;
            stack.Push((byte)(v & 0x7F));
            while ((v >>= 7) > 0) stack.Push((byte)(0x80 | (v & 0x7F)));
            outBytes.AddRange(stack);
        }
        return outBytes.ToArray();
    }

    // --- Dekodierung ------------------------------------------------------------------------------

    private static List<VarBind> Parse(byte[] data, out int requestId, out int errorStatus)
    {
        requestId = -1; errorStatus = 0;
        var result = new List<VarBind>();
        var pos = 0;
        if (!ReadTlv(data, ref pos, data.Length, out var tag, out var start, out var len) || tag != 0x30) return result;
        var end = start + len;
        pos = start;
        // Version, Community
        if (!ReadTlv(data, ref pos, end, out _, out var s1, out var l1)) return result; pos = s1 + l1;
        if (!ReadTlv(data, ref pos, end, out _, out var s2, out var l2)) return result; pos = s2 + l2;
        // PDU
        if (!ReadTlv(data, ref pos, end, out var pduTag, out var ps, out var pl) || (pduTag & 0xE0) != 0xA0) return result;
        var pend = ps + pl;
        pos = ps;
        if (!ReadTlv(data, ref pos, pend, out _, out var rs, out var rl)) return result;
        requestId = (int)ReadInt(data, rs, rl); pos = rs + rl;
        if (!ReadTlv(data, ref pos, pend, out _, out var es, out var el)) return result;
        errorStatus = (int)ReadInt(data, es, el); pos = es + el;
        if (!ReadTlv(data, ref pos, pend, out _, out var eis, out var eil)) return result; pos = eis + eil;
        if (!ReadTlv(data, ref pos, pend, out var listTag, out var ls, out var ll) || listTag != 0x30) return result;
        var lend = ls + ll;
        pos = ls;
        while (pos < lend && result.Count < 64)
        {
            if (!ReadTlv(data, ref pos, lend, out var vbTag, out var vs, out var vl) || vbTag != 0x30) break;
            var vpos = vs;
            var vend = vs + vl;
            pos = vend;
            if (!ReadTlv(data, ref vpos, vend, out var oidTag, out var os, out var ol) || oidTag != 0x06) continue;
            var oid = DecodeOid(data, os, ol);
            vpos = os + ol;
            if (!ReadTlv(data, ref vpos, vend, out var valTag, out var valS, out var valL)) continue;
            result.Add(new VarBind(oid, DecodeValue(data, valTag, valS, valL)));
        }
        return result;
    }

    // Liest Tag und Länge; start/len beschreiben den Inhalt. Höchstens 2 Längenbytes, nie über end.
    private static bool ReadTlv(byte[] d, ref int pos, int end, out byte tag, out int start, out int len)
    {
        tag = 0; start = 0; len = 0;
        if (pos + 2 > end || end > d.Length) return false;
        tag = d[pos++];
        int l = d[pos++];
        if ((l & 0x80) != 0)
        {
            var n = l & 0x7F;
            if (n is < 1 or > 2 || pos + n > end) return false;
            l = 0;
            for (var i = 0; i < n; i++) l = (l << 8) | d[pos++];
        }
        if (l < 0 || l > end - pos) return false;
        start = pos; len = l;
        pos += l;
        return true;
    }

    private static long ReadInt(byte[] d, int s, int l)
    {
        if (l is < 1 or > 8) return 0;
        long v = (d[s] & 0x80) != 0 ? -1 : 0;
        for (var i = 0; i < l; i++) v = (v << 8) | d[s + i];
        return v;
    }

    private static ulong ReadUnsigned(byte[] d, int s, int l)
    {
        if (l is < 1 or > 9) return 0;
        ulong v = 0;
        for (var i = 0; i < l; i++) v = (v << 8) | d[s + i];
        return v;
    }

    private static string DecodeOid(byte[] d, int s, int l)
    {
        if (l < 1) return "";
        var sb = new StringBuilder();
        sb.Append(d[s] / 40).Append('.').Append(d[s] % 40);
        ulong v = 0;
        for (var i = 1; i < l && i < 128; i++)
        {
            v = (v << 7) | (uint)(d[s + i] & 0x7F);
            if ((d[s + i] & 0x80) == 0) { sb.Append('.').Append(v); v = 0; }
        }
        return sb.ToString();
    }

    private static object? DecodeValue(byte[] d, byte tag, int s, int l) => tag switch
    {
        0x02 => ReadInt(d, s, l),                                      // INTEGER
        0x04 => Encoding.UTF8.GetString(d, s, Math.Min(l, 1024)).Replace("\0", "").Trim(), // OCTET STRING
        0x06 => DecodeOid(d, s, l),
        0x40 => l == 4 ? $"{d[s]}.{d[s + 1]}.{d[s + 2]}.{d[s + 3]}" : null, // IpAddress
        0x41 or 0x42 or 0x43 or 0x46 => (long)ReadUnsigned(d, s, l),   // Counter32, Gauge32, TimeTicks, Counter64
        _ => null,                                                      // NULL, noSuchObject (0x80) …
    };
}

// Abfrage der eingerichteten SNMP-Ziele je nach Profil (generic, printer, ups, switch).
[SupportedOSPlatform("windows")]
internal static class SnmpPoller
{
    public static List<SnmpResult> PollAll(List<Watch.SnmpTarget> targets)
    {
        var results = new System.Collections.Concurrent.ConcurrentBag<SnmpResult>();
        var tasks = targets.Select(t => Task.Run(async () => results.Add(await PollAsync(t)))).ToArray();
        Task.WaitAll(tasks, TimeSpan.FromSeconds(90));
        return results.ToList();
    }

    private static async Task<SnmpResult> PollAsync(Watch.SnmpTarget t)
    {
        var r = new SnmpResult { Id = t.Id };
        try
        {
            if (!IPAddress.TryParse(t.Host, out var ip))
            {
                var addrs = await Dns.GetHostAddressesAsync(t.Host);
                ip = addrs.FirstOrDefault(a => a.AddressFamily == AddressFamily.InterNetwork) ?? throw new InvalidOperationException("Name nicht auflösbar");
            }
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
