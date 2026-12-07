using System.Text;
using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

// Agent 2.9, Abgleich Nr. 17: DNS-Anfrage/-Antwort im Wire-Format. Eingaberegeln gleich mit doku
// rmm/command-state.js (DNS_NAME_RE, DNS_SERVER_RE) — Fälle in doku/agent29-certs-net.test.js gleich halten.
public sealed class DnsWireTests
{
    [Theory]
    [InlineData("firma.de", true)]
    [InlineData("mail.firma.de.", true)]
    [InlineData("_sip._tcp.firma.de", true)]
    [InlineData("srv-dc01", true)]
    [InlineData("a..b", false)]
    [InlineData("-a.de", false)]
    [InlineData("a b.de", false)]
    [InlineData("a;calc.de", false)]
    [InlineData("a&b", false)]
    [InlineData("", false)]
    public void Names(string name, bool ok) => Assert.Equal(ok, DnsWire.NameValid(name));

    [Fact]
    public void Long_names_and_labels_are_rejected()
    {
        Assert.True(DnsWire.NameValid(new string('a', 63) + ".de"));
        Assert.False(DnsWire.NameValid(new string('a', 64) + ".de"));
        Assert.False(DnsWire.NameValid(string.Join(".", Enumerable.Repeat("abcdefghi", 26))));
    }

    [Theory]
    [InlineData("1.1.1.1", true)]
    [InlineData("192.168.178.1", true)]
    [InlineData("256.1.1.1", false)]
    [InlineData("1.1.1", false)]
    [InlineData("dns.google", false)]
    [InlineData("::1", false)]
    public void Servers(string s, bool ok) => Assert.Equal(ok, DnsWire.ServerValid(s));

    [Fact]
    public void Input_errors()
    {
        Assert.Equal("", DnsWire.InputError("firma.de", "MX", ""));
        Assert.Equal("", DnsWire.InputError("192.168.1.10", "PTR", "192.168.1.1"));
        Assert.Equal("", DnsWire.InputError("2001:db8::1", "PTR", ""));
        Assert.NotEqual("", DnsWire.InputError("192.168.1.10;x", "PTR", ""));
        Assert.NotEqual("", DnsWire.InputError("firma.de", "ANY", ""));
        Assert.NotEqual("", DnsWire.InputError("firma.de", "A", "dns.google"));
        Assert.NotEqual("", DnsWire.InputError("2001:db8::1", "A", ""));
    }

    [Fact]
    public void Reverse_names()
    {
        Assert.Equal("10.1.168.192.in-addr.arpa", DnsWire.QueryName("192.168.1.10", "PTR"));
        Assert.StartsWith("1.0.0.0.", DnsWire.QueryName("2001:db8::1", "PTR"));
        Assert.EndsWith(".8.b.d.0.1.0.0.2.ip6.arpa", DnsWire.QueryName("2001:db8::1", "PTR"));
        Assert.Equal("192.168.1.10", DnsWire.QueryName("192.168.1.10", "A"));
    }

    [Fact]
    public void Query_bytes()
    {
        var q = DnsWire.BuildQuery(0x1234, "ab.de", 15);
        Assert.Equal(new byte[] { 0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 2, (byte)'a', (byte)'b', 2, (byte)'d', (byte)'e', 0, 0, 15, 0, 1 }, q);
    }

    // Antwort aus Bausteinen: Kopf, Frage (firma.de MX), Einträge mit Namenskompression auf Offset 12.
    private static byte[] Response(ushort id, int rcode, ushort qtype, params byte[][] answers)
    {
        var b = new List<byte> { (byte)(id >> 8), (byte)id, 0x81, (byte)(0x80 | rcode), 0, 1, 0, (byte)answers.Length, 0, 0, 0, 0 };
        b.AddRange(new byte[] { 5, (byte)'f', (byte)'i', (byte)'r', (byte)'m', (byte)'a', 2, (byte)'d', (byte)'e', 0, 0, (byte)qtype, 0, 1 });
        foreach (var a in answers) b.AddRange(a);
        return b.ToArray();
    }
    private static byte[] Rr(ushort type, byte[] rdata) =>
        new byte[] { 0xC0, 12, (byte)(type >> 8), (byte)type, 0, 1, 0, 0, 0x0E, 0x10, (byte)(rdata.Length >> 8), (byte)rdata.Length }.Concat(rdata).ToArray();

    [Fact]
    public void Parses_a_mx_txt_srv_with_compression()
    {
        var mx = new byte[] { 0, 10, 4, (byte)'m', (byte)'a', (byte)'i', (byte)'l', 0xC0, 12 };
        var txt = new byte[] { 5 }.Concat(Encoding.ASCII.GetBytes("v=spf")).Concat(new byte[] { 3 }).Concat(Encoding.ASCII.GetBytes("1 a")).ToArray();
        var srv = new byte[] { 0, 1, 0, 5, 0x13, 0xC4, 0xC0, 12 };
        var msg = Response(7, 0, 15, Rr(1, new byte[] { 192, 0, 2, 1 }), Rr(15, mx), Rr(16, txt), Rr(33, srv), Rr(6, new byte[] { 0 }));
        var r = DnsWire.Parse(msg, 7);
        Assert.Equal(0, r.Rcode);
        Assert.False(r.Truncated);
        Assert.Equal(4, r.Answers.Count); // SOA übersprungen
        Assert.Equal(new DnsWire.Answer("A", "firma.de", 3600, "192.0.2.1"), r.Answers[0]);
        Assert.Equal("10 mail.firma.de", r.Answers[1].Value);
        Assert.Equal("v=spf1 a", r.Answers[2].Value);
        Assert.Equal("1 5 5060 firma.de", r.Answers[3].Value);
    }

    [Fact]
    public void Nxdomain_and_wrong_id()
    {
        var r = DnsWire.Parse(Response(9, 3, 1), 9);
        Assert.Equal(3, r.Rcode);
        Assert.Empty(r.Answers);
        Assert.Contains("NXDOMAIN", DnsWire.RcodeText(3));
        Assert.Throws<FormatException>(() => DnsWire.Parse(Response(9, 0, 1), 10));
    }

    [Fact]
    public void Broken_answers_throw_instead_of_looping()
    {
        // Zeiger auf sich selbst
        var loop = Response(1, 0, 1).ToList();
        loop[7] = 1;
        loop.AddRange(new byte[] { 0xC0, (byte)loop.Count });
        Assert.Throws<FormatException>(() => DnsWire.Parse(loop.ToArray(), 1));
        // Länge über das Ende hinaus
        var cut = Response(1, 0, 1, Rr(1, new byte[] { 1, 2, 3, 4 }));
        Assert.Throws<FormatException>(() => DnsWire.Parse(cut[..^2], 1));
        // A-Eintrag mit falscher Länge
        Assert.Throws<FormatException>(() => DnsWire.Parse(Response(1, 0, 1, Rr(1, new byte[] { 1, 2, 3 })), 1));
        Assert.Throws<FormatException>(() => DnsWire.Parse(new byte[5], 1));
    }

    [Fact]
    public void Txt_control_characters_are_removed()
    {
        var txt = new byte[] { 4, (byte)'a', 0x07, (byte)'\n', (byte)'b' };
        var r = DnsWire.Parse(Response(2, 0, 16, Rr(16, txt)), 2);
        Assert.Equal("a  b", r.Answers[0].Value);
    }
}
