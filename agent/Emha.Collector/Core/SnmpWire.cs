using System.Text;

namespace Emha.Collector.Core;

// SNMPv2c im Wire-Format (BER): Anfrage bauen und Antwort lesen, ohne Fremdpaket (seit 2.6 in Tools/SnmpClient.cs,
// seit 2.9 hier, damit build.sh Schritt 0 es plattformneutral prüft). Antworten kommen von Geräten im LAN und werden
// misstrauisch gelesen: jede Länge wird gegen den Rest des Pakets geprüft, höchstens 64 Werte je Paket, Texte
// gekürzt; nichts davon wirft — ein kaputtes Paket ergibt eine leere Liste (Review 2026-09-23, Abgleich Nr. 16).
internal static class SnmpWire
{
    // Tag des Werts bleibt erhalten, damit der Server Zähler (Rate) von Messwerten unterscheiden kann.
    public sealed record VarBind(string Oid, object? Value, byte Tag);

    public const byte GetRequest = 0xA0;
    public const byte GetNextRequest = 0xA1;
    public const int MaxBinds = 64;

    public static byte[] BuildRequest(byte pduType, int requestId, byte[] community, IReadOnlyList<string> oids)
    {
        var binds = oids.SelectMany(o => Tlv(0x30, Tlv(0x06, EncodeOid(o)).Concat(new byte[] { 0x05, 0x00 }).ToArray())).ToArray();
        var pdu = Tlv(pduType, Tlv(0x02, EncodeInt(requestId)).Concat(Tlv(0x02, new byte[] { 0 })).Concat(Tlv(0x02, new byte[] { 0 })).Concat(Tlv(0x30, binds)).ToArray());
        return Tlv(0x30, Tlv(0x02, new byte[] { 1 }).Concat(Tlv(0x04, community)).Concat(pdu).ToArray());
    }

    // Typname für die Antwort an den Server (Spec: integer|counter32|counter64|gauge|timeticks|string|oid|ip|none).
    public static string TypeName(byte tag) => tag switch
    {
        0x02 => "integer",
        0x04 => "string",
        0x06 => "oid",
        0x40 => "ip",
        0x41 => "counter32",
        0x42 => "gauge",
        0x43 => "timeticks",
        0x46 => "counter64",
        _ => "none",
    };

    // --- Kodierung --------------------------------------------------------------------------------

    private static byte[] Tlv(byte tag, byte[] v)
    {
        if (v.Length > 0xFFFF) throw new ArgumentException("SNMP-Anfrage zu groß");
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

    public static byte[] EncodeOid(string oid)
    {
        var raw = oid.Trim('.').Split('.');
        var parts = new uint[raw.Length];
        for (var i = 0; i < raw.Length; i++)
            if (!uint.TryParse(raw[i], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out parts[i]))
                throw new ArgumentException("OID ungültig");
        if (parts.Length < 2 || parts[0] > 2 || parts[1] > 39) throw new ArgumentException("OID zu kurz");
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

    public static List<VarBind> Parse(byte[] data, out int requestId, out int errorStatus)
    {
        requestId = -1; errorStatus = 0;
        var result = new List<VarBind>();
        if (data is null) return result;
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
        while (pos < lend && result.Count < MaxBinds)
        {
            if (!ReadTlv(data, ref pos, lend, out var vbTag, out var vs, out var vl) || vbTag != 0x30) break;
            var vpos = vs;
            var vend = vs + vl;
            pos = vend;
            if (!ReadTlv(data, ref vpos, vend, out var oidTag, out var os, out var ol) || oidTag != 0x06) continue;
            var oid = DecodeOid(data, os, ol);
            vpos = os + ol;
            if (!ReadTlv(data, ref vpos, vend, out var valTag, out var valS, out var valL)) continue;
            result.Add(new VarBind(oid, DecodeValue(data, valTag, valS, valL), valTag));
        }
        return result;
    }

    // Liest Tag und Länge; start/len beschreiben den Inhalt. Höchstens 2 Längenbytes, nie über end.
    private static bool ReadTlv(byte[] d, ref int pos, int end, out byte tag, out int start, out int len)
    {
        tag = 0; start = 0; len = 0;
        if (pos < 0 || pos + 2 > end || end > d.Length) return false;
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

    // Vorzeichenlos (Counter32, Gauge32, TimeTicks, Counter64); über long.MaxValue → kein Wert.
    private static long? ReadUnsigned(byte[] d, int s, int l)
    {
        if (l is < 1 or > 9) return null;
        if (l == 9 && d[s] != 0) return null;
        ulong v = 0;
        for (var i = 0; i < l; i++) v = (v << 8) | d[s + i];
        return v > long.MaxValue ? null : (long)v;
    }

    private static string DecodeOid(byte[] d, int s, int l)
    {
        if (l < 1) return "";
        var sb = new StringBuilder();
        var first = d[s];
        if (first < 80) sb.Append(first / 40).Append('.').Append(first % 40);
        else sb.Append("2.").Append(first - 80);
        ulong v = 0;
        for (var i = 1; i < l && i < 128; i++)
        {
            if (v > (ulong.MaxValue >> 7)) return "";   // Bogen über 64 Bit: kaputt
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
        0x41 or 0x42 or 0x43 or 0x46 => ReadUnsigned(d, s, l),         // Counter32, Gauge32, TimeTicks, Counter64
        _ => null,                                                      // NULL, noSuchObject (0x80) …
    };
}
