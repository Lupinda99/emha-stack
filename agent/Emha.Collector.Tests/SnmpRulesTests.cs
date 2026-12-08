using System.Net;
using System.Text;
using System.Text.Json;
using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

// Agent 2.9, Abgleich Nr. 16: eigene SNMP-OIDs. OID-Regel gleich mit doku rmm/snmp-oids.js (oidValid) — Fälle in
// doku/agent29-snmp.test.js gleich halten. Dazu: private Ziele, Heartbeat-Liste, BER-Parser gegen kaputte
// Antworten, generisches Get/Walk mit harten Grenzen.
public sealed class SnmpRulesTests
{
    [Theory]
    [InlineData("1.3.6.1.4.1.12356.101.4.1.3.0", true)]
    [InlineData("1.3.6.1.2.1.1.5.0", true)]
    [InlineData("1.3.6.1.4.1.41112.1.6.1.2.1.8", true)]
    [InlineData("1.3.6.1.2.1.1.4294967295", true)]
    [InlineData("", false)]
    [InlineData("1.3.6.1", false)]
    [InlineData("1.3.6", false)]
    [InlineData("2.3.6.1.4.1.1", false)]
    [InlineData(".1.3.6.1.2.1.1.5.0", false)]
    [InlineData("1.3.6.1.2.1.1.5.0.", false)]
    [InlineData("1.3.6.1.2.1..5.0", false)]
    [InlineData("1.3.6.1.2.1.1.5.a", false)]
    [InlineData("1.3.6.1.2.1.01.5", false)]
    [InlineData("1.3.6.1.2.1.1.4294967296", false)]
    [InlineData("1.3.6.1.2.1.1.5.0 ", false)]
    [InlineData("1.3.6.1.2.1.1.5.0;rm", false)]
    [InlineData("1.3.6.1.2.1.1.٥.0", false)]
    public void Oid_syntax(string oid, bool ok) => Assert.Equal(ok, SnmpRules.OidValid(oid));

    [Fact]
    public void Oid_arc_count_is_limited()
    {
        Assert.True(SnmpRules.OidValid("1.3.6.1" + string.Concat(Enumerable.Repeat(".1", 60))));
        Assert.False(SnmpRules.OidValid("1.3.6.1" + string.Concat(Enumerable.Repeat(".1", 61))));
        Assert.False(SnmpRules.OidValid(null));
    }

    [Theory]
    [InlineData("10.0.0.1", true)]
    [InlineData("172.16.5.4", true)]
    [InlineData("172.31.255.254", true)]
    [InlineData("192.168.178.1", true)]
    [InlineData("10.1.255.1", true)]
    [InlineData("::ffff:192.168.1.1", true)]
    // Review 12-08 Nr. 4/7: Link-Local (Metadatendienst), Netz-/Broadcast-Endung, IPv6 (noch nicht unterstützt).
    [InlineData("169.254.1.1", false)]
    [InlineData("169.254.169.254", false)]
    [InlineData("192.168.1.255", false)]
    [InlineData("192.168.1.0", false)]
    [InlineData("172.31.255.255", false)]
    [InlineData("fd00::1", false)]
    [InlineData("fe80::1", false)]
    [InlineData("8.8.8.8", false)]
    [InlineData("172.32.0.1", false)]
    [InlineData("127.0.0.1", false)]
    [InlineData("0.0.0.0", false)]
    [InlineData("100.64.0.1", false)]
    [InlineData("2001:db8::1", false)]
    [InlineData("::1", false)]
    [InlineData("224.0.0.1", false)]
    [InlineData("::ffff:8.8.8.8", false)]
    public void Only_private_targets(string ip, bool ok) => Assert.Equal(ok, SnmpRules.IsPrivate(IPAddress.Parse(ip)));

    [Fact]
    public void Name_resolution_picks_a_private_address_ipv4_first()
    {
        var pick = SnmpRules.PickPrivate(new[] { IPAddress.Parse("8.8.8.8"), IPAddress.Parse("fd00::5"), IPAddress.Parse("192.168.1.9") });
        Assert.Equal(IPAddress.Parse("192.168.1.9"), pick);
        Assert.Null(SnmpRules.PickPrivate(new[] { IPAddress.Parse("8.8.8.8") }));
        Assert.Null(SnmpRules.PickPrivate(new[] { IPAddress.Parse("fd00::5") }));   // nur IPv4
    }

    [Fact]
    public void Text_is_cleaned_and_cut()
    {
        Assert.Equal("v7.2.<b>", SnmpRules.CleanText("v7.2.\u0007<b>\r\n"));
        Assert.Equal(200, SnmpRules.CleanText(new string('x', 5000)).Length);
        Assert.Equal("", SnmpRules.CleanText(null));
        // Kein halbes Ersatzzeichenpaar am Ende.
        var s = SnmpRules.CleanText(new string('x', 199) + "\U0001F600");
        Assert.False(char.IsHighSurrogate(s[^1]));
    }

    private static JsonElement Target(string json) => JsonDocument.Parse(json).RootElement;

    [Fact]
    public void Heartbeat_oids_are_validated_deduplicated_and_capped()
    {
        var oids = string.Join(",", Enumerable.Range(1, 40).Select(i => $"{{\"oid\":\"1.3.6.1.4.1.9.{i}.0\",\"walk\":{(i % 2 == 0 ? "true" : "false")}}}"));
        var list = SnmpRules.ReadOids(Target($"{{\"id\":1,\"oids\":[{{\"oid\":\"1.3.6.1.4.1.9.1.0\"}},{{\"oid\":\"evil;cmd\"}},{{\"oid\":5}},\"x\",{oids}]}}"));
        Assert.Equal(SnmpRules.MaxOids, list.Count);
        Assert.Equal("1.3.6.1.4.1.9.1.0", list[0].Oid);
        Assert.False(list[0].Walk);
        Assert.True(list[1].Walk);                         // 9.2.0 (9.1.0 doppelt übersprungen)
        Assert.Equal(list.Count, list.Select(o => o.Oid).Distinct().Count());
        Assert.Empty(SnmpRules.ReadOids(Target("{\"id\":1}")));
        Assert.Empty(SnmpRules.ReadOids(Target("{\"id\":1,\"oids\":\"1.3.6.1.4.1.9.1.0\"}")));
    }

    [Fact]
    public void Watch_keeps_old_targets_and_reads_oids()
    {
        // Watch.cs ist Windows-Teil; die Lesefunktion für "oids" ist die geprüfte ReadOids oben. Ein Ziel ohne
        // "oids" (alter Server) ergibt eine leere Liste → der Agent fragt nur das eingebaute Profil ab.
        Assert.Empty(SnmpRules.ReadOids(Target("{\"id\":3,\"host\":\"10.0.0.2\",\"community\":\"public\",\"profile\":\"printer\"}")));
    }

    // --- BER ----------------------------------------------------------------------------------------

    private static byte[] Tlv(byte tag, params byte[][] parts)
    {
        var v = parts.SelectMany(p => p).ToArray();
        var len = v.Length < 128 ? new[] { (byte)v.Length } : v.Length < 256 ? new byte[] { 0x81, (byte)v.Length } : new byte[] { 0x82, (byte)(v.Length >> 8), (byte)v.Length };
        return new[] { tag }.Concat(len).Concat(v).ToArray();
    }

    private static byte[] Response(int id, int error, params (string Oid, byte Tag, byte[] Value)[] binds) =>
        Tlv(0x30, Tlv(0x02, new byte[] { 1 }), Tlv(0x04, Encoding.ASCII.GetBytes("public")),
            Tlv(0xA2, Tlv(0x02, new[] { (byte)id }), Tlv(0x02, new[] { (byte)error }), Tlv(0x02, new byte[] { 0 }),
                Tlv(0x30, binds.Select(b => Tlv(0x30, Tlv(0x06, SnmpWire.EncodeOid(b.Oid)), Tlv(b.Tag, b.Value))).ToArray())));

    [Fact]
    public void Parses_values_with_type()
    {
        var data = Response(7, 0,
            ("1.3.6.1.4.1.9.1.0", 0x42, new byte[] { 0x5F }),                                 // Gauge 95
            ("1.3.6.1.4.1.9.2.0", 0x41, new byte[] { 0x00, 0xFF, 0xFF, 0xFF, 0xFF }),           // Counter32 max
            ("1.3.6.1.4.1.9.3.0", 0x04, Encoding.UTF8.GetBytes("Fan\u0000ok")),
            ("1.3.6.1.4.1.9.4.0", 0x46, new byte[] { 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF }), // Counter64 > long → kein Wert
            ("1.3.6.1.4.1.9.5.0", 0x80, Array.Empty<byte>()));                                   // noSuchObject
        var r = SnmpWire.Parse(data, out var id, out var err);
        Assert.Equal(7, id);
        Assert.Equal(0, err);
        Assert.Equal(5, r.Count);
        Assert.Equal(95L, r[0].Value);
        Assert.Equal("gauge", SnmpWire.TypeName(r[0].Tag));
        Assert.Equal(4294967295L, r[1].Value);
        Assert.Equal("Fanok", r[2].Value);
        Assert.Null(r[3].Value);
        Assert.Null(r[4].Value);
        Assert.Equal("none", SnmpWire.TypeName(r[4].Tag));
    }

    [Fact]
    public void Broken_packets_never_throw()
    {
        var good = Response(7, 0, ("1.3.6.1.4.1.9.1.0", 0x42, new byte[] { 0x5F }));
        // Jede Kürzung, jede einzelne Bitkippe: nie eine Ausnahme, nie mehr als 64 Werte.
        for (var n = 0; n <= good.Length; n++) SnmpWire.Parse(good[..n], out _, out _);
        for (var i = 0; i < good.Length; i++)
            for (var bit = 0; bit < 8; bit++)
            {
                var b = (byte[])good.Clone();
                b[i] ^= (byte)(1 << bit);
                Assert.True(SnmpWire.Parse(b, out _, out _).Count <= SnmpWire.MaxBinds);
            }
        Assert.Empty(SnmpWire.Parse(new byte[] { 0x30, 0x84, 0xFF, 0xFF, 0xFF, 0xFF }, out _, out _));   // 4 Längenbytes
        Assert.Empty(SnmpWire.Parse(Array.Empty<byte>(), out _, out _));
        var rnd = new Random(16);
        for (var k = 0; k < 2000; k++)
        {
            var junk = new byte[rnd.Next(0, 300)];
            rnd.NextBytes(junk);
            SnmpWire.Parse(junk, out _, out _);
        }
        // Mehr als 64 Werte im Paket: nach 64 Schluss.
        var many = Response(1, 0, Enumerable.Range(1, 80).Select(i => ($"1.3.6.1.4.1.9.{i}.0", (byte)0x02, new byte[] { 1 })).ToArray());
        Assert.Equal(SnmpWire.MaxBinds, SnmpWire.Parse(many, out _, out _).Count);
    }

    [Fact]
    public void Request_encoding_round_trips_the_oid()
    {
        var req = SnmpWire.BuildRequest(SnmpWire.GetRequest, 300, Encoding.ASCII.GetBytes("public"), new[] { "1.3.6.1.4.1.41112.1.6.1.2.1.8" });
        // Eine Anfrage hat dasselbe Gerüst wie eine Antwort: der Parser liest die OID zurück.
        var back = SnmpWire.Parse(req, out var id, out _);
        Assert.Equal(300, id);
        Assert.Equal("1.3.6.1.4.1.41112.1.6.1.2.1.8", Assert.Single(back).Oid);
        Assert.Throws<ArgumentException>(() => SnmpWire.EncodeOid("1.3.x"));
    }

    // --- Generisches Get/Walk ------------------------------------------------------------------------

    private sealed class FakeAgent : ISnmpQuery
    {
        public readonly SortedDictionary<string, SnmpWire.VarBind> Mib = new(Comparer<string>.Create(CompareOid));
        public int Calls;
        public Func<string[], Exception?>? FailGet;
        public bool LoopWalk;
        public bool PingPong;

        public Task<List<SnmpWire.VarBind>> GetAsync(params string[] oids)
        {
            Calls++;
            var ex = FailGet?.Invoke(oids);
            if (ex is not null) throw ex;
            return Task.FromResult(oids.Select(o => Mib.TryGetValue(o, out var v) ? v : new SnmpWire.VarBind(o, null, 0x80)).ToList());
        }

        public Task<List<SnmpWire.VarBind>> GetNextAsync(string oid)
        {
            Calls++;
            if (LoopWalk) return Task.FromResult(new List<SnmpWire.VarBind> { new(oid, 1L, 0x02) });
            // Kaputtes Gerät: A → B → A → B … (Review Nr. 3).
            if (PingPong)
            {
                const string b = "1.3.6.1.4.1.9.2";
                var n = oid == b + ".1" ? b + ".2" : b + ".1";
                return Task.FromResult(new List<SnmpWire.VarBind> { new(n, 1L, 0x02) });
            }
            var next = Mib.Keys.FirstOrDefault(k => CompareOid(k, oid) > 0);
            return Task.FromResult(next is null ? new List<SnmpWire.VarBind> { new(oid, null, 0x82) } : new List<SnmpWire.VarBind> { Mib[next] });
        }

        private static int CompareOid(string? a, string? b)
        {
            var x = (a ?? "").Split('.').Select(ulong.Parse).ToArray();
            var y = (b ?? "").Split('.').Select(ulong.Parse).ToArray();
            for (var i = 0; i < Math.Min(x.Length, y.Length); i++) if (x[i] != y[i]) return x[i].CompareTo(y[i]);
            return x.Length.CompareTo(y.Length);
        }

        public void Set(string oid, object? v, byte tag) => Mib[oid] = new SnmpWire.VarBind(oid, v, tag);
    }

    private static SnmpRules.OidRequest Get(string o) => new(o, false);
    private static SnmpRules.OidRequest Walk(string o) => new(o, true);

    [Fact]
    public async Task Get_and_walk_collect_typed_values()
    {
        var a = new FakeAgent();
        a.Set("1.3.6.1.4.1.9.1.0", 95L, 0x42);
        a.Set("1.3.6.1.4.1.9.2.1", 4L, 0x02);
        a.Set("1.3.6.1.4.1.9.2.2", 6L, 0x02);
        a.Set("1.3.6.1.4.1.9.3.1", 1000L, 0x41);
        a.Set("1.3.6.1.4.1.9.5.0", "v7\u0007.2", 0x04);
        var v = await SnmpOidPoller.CollectAsync(a, new[] { Get("1.3.6.1.4.1.9.1.0"), Walk("1.3.6.1.4.1.9.2"), Get("1.3.6.1.4.1.9.5.0"), Get("1.3.6.1.4.1.9.9.0") }, TimeSpan.FromSeconds(20));
        Assert.Contains(v, x => x.Q == "1.3.6.1.4.1.9.1.0" && x.Type == "gauge" && Equals(x.V, 95L));
        Assert.Equal(new object?[] { 4L, 6L }, v.Where(x => x.Q == "1.3.6.1.4.1.9.2").Select(x => x.V).ToArray());
        Assert.Contains(v, x => x.Q == "1.3.6.1.4.1.9.5.0" && Equals(x.V, "v7.2"));
        Assert.Contains(v, x => x.Q == "1.3.6.1.4.1.9.9.0" && x.Type == "none" && x.V is null);
        Assert.DoesNotContain(v, x => x.Oid.StartsWith("1.3.6.1.4.1.9.3", StringComparison.Ordinal));   // Walk bleibt unter seiner OID
        Assert.Equal(4, a.Calls);   // 1 GET-Paket, 3 GETNEXT (zwei Zeilen + Ende)
    }

    [Fact]
    public async Task Walk_is_capped_and_stops_on_loops()
    {
        var a = new FakeAgent();
        for (var i = 1; i <= 100; i++) a.Set($"1.3.6.1.4.1.9.2.{i}", 1L, 0x02);
        var v = await SnmpOidPoller.CollectAsync(a, new[] { Walk("1.3.6.1.4.1.9.2") }, TimeSpan.FromSeconds(20));
        Assert.Equal(SnmpRules.MaxWalkRows, v.Count);
        var loop = new FakeAgent { LoopWalk = true };
        var l = await SnmpOidPoller.CollectAsync(loop, new[] { Walk("1.3.6.1.4.1.9.2") }, TimeSpan.FromSeconds(20));
        Assert.Empty(l);   // Gerät antwortet immer mit derselben OID: kein Fortschritt, Schluss
        Assert.Equal(1, loop.Calls);
        // A → B → A: nur streng aufsteigend, die Rückkehr zu A beendet den Walk.
        var pp = new FakeAgent { PingPong = true };
        var r = await SnmpOidPoller.CollectAsync(pp, new[] { Walk("1.3.6.1.4.1.9.2") }, TimeSpan.FromSeconds(20));
        Assert.Equal(new[] { "1.3.6.1.4.1.9.2.1", "1.3.6.1.4.1.9.2.2" }, r.Select(x => x.Oid).ToArray());
        Assert.True(SnmpRules.CompareOid("1.3.6.1.10", "1.3.6.1.9") > 0, "numerisch, nicht als Text");
        Assert.True(SnmpRules.CompareOid("1.3.6.1.9.1", "1.3.6.1.9") > 0);
    }

    [Fact]
    public void Agent_enforces_the_limit_of_targets_with_oids()
    {
        var n = 0;
        var got = Enumerable.Range(1, 15).Select(_ => SnmpRules.ReadOids(Target("{\"id\":1,\"oids\":[{\"oid\":\"1.3.6.1.4.1.9.1.0\"}]}"), ref n)).ToList();
        Assert.Equal(SnmpRules.MaxOidTargets, got.Count(g => g.Count > 0));
        Assert.All(got.Skip(SnmpRules.MaxOidTargets), g => Assert.Empty(g));
        Assert.Equal(SnmpRules.MaxOidTargets, n);
        Assert.Equal(10, SnmpRules.MaxOidTargets);   // gleich mit doku snmp-oids.js LIMITS.maxOidTargets
    }

    [Fact]
    public async Task Total_values_per_target_are_capped()
    {
        var a = new FakeAgent();
        var reqs = new List<SnmpRules.OidRequest>();
        for (var t = 1; t <= SnmpRules.MaxOids; t++)
        {
            reqs.Add(Walk($"1.3.6.1.4.1.9.{t}"));
            for (var i = 1; i <= 40; i++) a.Set($"1.3.6.1.4.1.9.{t}.{i}", 1L, 0x02);
        }
        var v = await SnmpOidPoller.CollectAsync(a, reqs, TimeSpan.FromSeconds(20));
        Assert.Equal(SnmpRules.MaxValues, v.Count);
        Assert.True(a.Calls <= SnmpRules.MaxValues + SnmpRules.MaxOids);
    }

    [Fact]
    public async Task Budget_and_errors_become_entries_not_exceptions()
    {
        var a = new FakeAgent();
        a.Set("1.3.6.1.4.1.9.1.0", 1L, 0x02);
        var late = await SnmpOidPoller.CollectAsync(a, new[] { Get("1.3.6.1.4.1.9.1.0"), Walk("1.3.6.1.4.1.9.2") }, TimeSpan.Zero);
        Assert.All(late, x => Assert.Equal("error", x.Type));
        Assert.Equal(new[] { "Zeitlimit", "Zeitlimit" }, late.Select(x => (string)x.V!).ToArray());
        Assert.Equal(0, a.Calls);

        var timeout = new FakeAgent { FailGet = _ => new TimeoutException("Keine SNMP-Antwort") };
        var t = await SnmpOidPoller.CollectAsync(timeout, new[] { Get("1.3.6.1.4.1.9.1.0"), Get("1.3.6.1.4.1.9.2.0") }, TimeSpan.FromSeconds(20));
        Assert.Equal(2, t.Count);
        Assert.All(t, x => Assert.Equal("Keine SNMP-Antwort", x.V));
        Assert.Equal(1, timeout.Calls);   // kein Einzelnachfragen nach einer Zeitüberschreitung

        // Ganzes Paket abgelehnt (SNMP-Fehler) → einzeln nachfragen; nur die schlechte OID bleibt Fehler.
        var v1 = new FakeAgent { FailGet = oids => oids.Contains("1.3.6.1.4.1.9.2.0") ? new InvalidOperationException("SNMP-Fehler 2") : null };
        v1.Set("1.3.6.1.4.1.9.1.0", 5L, 0x02);
        var r = await SnmpOidPoller.CollectAsync(v1, new[] { Get("1.3.6.1.4.1.9.1.0"), Get("1.3.6.1.4.1.9.2.0") }, TimeSpan.FromSeconds(20));
        Assert.Contains(r, x => x.Q == "1.3.6.1.4.1.9.1.0" && Equals(x.V, 5L));
        Assert.Contains(r, x => x.Q == "1.3.6.1.4.1.9.2.0" && x.Type == "error" && Equals(x.V, "SNMP-Fehler 2"));
    }

    [Fact]
    public void Packet_total_is_capped_in_target_order()
    {
        Assert.Equal(new[] { 256, 144, 0, 0 }, SnmpRules.CapTotal(new[] { 256, 256, 10, 0 }));
        Assert.Equal(new[] { 3, 4 }, SnmpRules.CapTotal(new[] { 3, 4 }));
        Assert.Equal(400, SnmpRules.CapTotal(Enumerable.Repeat(256, 100).ToList()).Sum());
    }

    [Fact]
    public async Task Invalid_requests_are_never_sent()
    {
        var a = new FakeAgent();
        var v = await SnmpOidPoller.CollectAsync(a, new[] { Get("1.3.6.1"), Walk("evil"), Get("1.3.6.1.4.1.9.1.0") }, TimeSpan.FromSeconds(20));
        Assert.Single(v);
        Assert.Equal(1, a.Calls);
    }
}
