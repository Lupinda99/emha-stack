using System.Buffers.Binary;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace Emha.Collector.Core;

// DNS-Abfrage im Wire-Format (RFC 1035) für NET_NSLOOKUP und die Probe dns_resolve (Agent 2.9, Abgleich
// Nr. 17): Anfrage bauen und Antwort lesen, ohne nslookup.exe und ohne Shell — die Eingaben gehen nie in eine
// Befehlszeile. Plattformneutral, damit build.sh (Schritt 0) es im Linux-Container prüft. Gesendet wird per
// UDP in Tools/NetTools.cs. Dieselben Eingaberegeln stehen in doku rmm/command-state.js (DNS_NAME_RE …).
internal static class DnsWire
{
    public static readonly string[] Types = { "A", "AAAA", "CNAME", "MX", "NS", "PTR", "SRV", "TXT" };
    private static readonly Dictionary<string, ushort> TypeCodes = new()
    {
        ["A"] = 1, ["NS"] = 2, ["CNAME"] = 5, ["PTR"] = 12, ["MX"] = 15, ["TXT"] = 16, ["AAAA"] = 28, ["SRV"] = 33,
    };

    // Hostname oder SRV-Name (_sip._tcp.firma.de); höchstens 253 Zeichen, Labels bis 63.
    private static readonly Regex NameRe = new(@"^(?=.{1,253}$)[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62})(?:\.[A-Za-z0-9_][A-Za-z0-9_-]{0,62})*\.?$", RegexOptions.CultureInvariant);
    private static readonly Regex Ipv4Re = new(@"^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$", RegexOptions.CultureInvariant);

    public static bool NameValid(string? name) => name is not null && NameRe.IsMatch(name);
    public static bool ServerValid(string? server) => server is not null && Ipv4Re.IsMatch(server);
    public static ushort? TypeCode(string? type) => type is not null && TypeCodes.TryGetValue(type, out var c) ? c : null;

    // PTR: eine IP-Adresse wird zum Rückwärtsnamen (1.2.3.4 → 4.3.2.1.in-addr.arpa).
    public static string QueryName(string name, string type)
    {
        if (type == "PTR" && IPAddress.TryParse(name, out var ip))
        {
            var bytes = ip.GetAddressBytes();
            if (bytes.Length == 4) return $"{bytes[3]}.{bytes[2]}.{bytes[1]}.{bytes[0]}.in-addr.arpa";
            var nibbles = bytes.Reverse().SelectMany(b => new[] { (b & 0xF).ToString("x"), (b >> 4).ToString("x") });
            return string.Join(".", nibbles) + ".ip6.arpa";
        }
        return name;
    }

    // Eingabe → Fehlertext ("" = in Ordnung).
    public static string InputError(string name, string type, string server)
    {
        if (TypeCode(type) is null) return "Unbekannter Eintragstyp";
        var isIp = IPAddress.TryParse(name, out _);
        if (!(NameValid(name) || (type == "PTR" && isIp))) return "Ungültiger Name";
        if (server.Length > 0 && !ServerValid(server)) return "DNS-Server: nur eine IPv4-Adresse";
        return "";
    }

    public static byte[] BuildQuery(ushort id, string name, ushort type)
    {
        var buf = new List<byte>(32 + name.Length);
        buf.AddRange(new byte[] { (byte)(id >> 8), (byte)id, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0 }); // RD, 1 Frage
        foreach (var label in name.TrimEnd('.').Split('.'))
        {
            var b = Encoding.ASCII.GetBytes(label);
            buf.Add((byte)b.Length);
            buf.AddRange(b);
        }
        buf.Add(0);
        buf.AddRange(new byte[] { (byte)(type >> 8), (byte)type, 0, 1 }); // IN
        return buf.ToArray();
    }

    public sealed record Answer(string Type, string Name, uint Ttl, string Value);
    public sealed record Response(int Rcode, bool Truncated, IReadOnlyList<Answer> Answers);

    public static string RcodeText(int rcode) => rcode switch
    {
        0 => "",
        1 => "Anfrage fehlerhaft (FORMERR)",
        2 => "Serverfehler (SERVFAIL)",
        3 => "Name existiert nicht (NXDOMAIN)",
        4 => "Nicht unterstützt (NOTIMP)",
        5 => "Abgelehnt (REFUSED)",
        _ => $"DNS-Fehler {rcode}",
    };

    // Antwort lesen. Wirft FormatException bei kaputten Daten (Zeiger ins Leere, Schleifen, Längen).
    public static Response Parse(byte[] msg, ushort expectId)
    {
        if (msg.Length < 12) throw new FormatException("Antwort zu kurz");
        if (BinaryPrimitives.ReadUInt16BigEndian(msg) != expectId) throw new FormatException("Falsche Antwort-ID");
        var flags = BinaryPrimitives.ReadUInt16BigEndian(msg.AsSpan(2));
        if ((flags & 0x8000) == 0) throw new FormatException("Keine Antwort");
        var qd = BinaryPrimitives.ReadUInt16BigEndian(msg.AsSpan(4));
        var an = BinaryPrimitives.ReadUInt16BigEndian(msg.AsSpan(6));
        var pos = 12;
        for (var i = 0; i < qd; i++) { ReadName(msg, ref pos); pos += 4; }
        var answers = new List<Answer>();
        for (var i = 0; i < an && answers.Count < 100; i++)
        {
            var owner = ReadName(msg, ref pos);
            Need(msg, pos, 10);
            var type = BinaryPrimitives.ReadUInt16BigEndian(msg.AsSpan(pos));
            var ttl = BinaryPrimitives.ReadUInt32BigEndian(msg.AsSpan(pos + 4));
            var len = BinaryPrimitives.ReadUInt16BigEndian(msg.AsSpan(pos + 8));
            pos += 10;
            Need(msg, pos, len);
            var rd = pos;
            pos += len;
            var typeName = TypeCodes.FirstOrDefault(kv => kv.Value == type).Key;
            if (typeName is null) continue; // SOA, RRSIG … überspringen
            string value;
            switch (typeName)
            {
                case "A":
                    if (len != 4) throw new FormatException("A-Eintrag kaputt");
                    value = new IPAddress(msg.AsSpan(rd, 4)).ToString();
                    break;
                case "AAAA":
                    if (len != 16) throw new FormatException("AAAA-Eintrag kaputt");
                    value = new IPAddress(msg.AsSpan(rd, 16)).ToString();
                    break;
                case "CNAME": case "NS": case "PTR":
                    { var p = rd; value = ReadName(msg, ref p); }
                    break;
                case "MX":
                    {
                        Need(msg, rd, 2);
                        var pref = BinaryPrimitives.ReadUInt16BigEndian(msg.AsSpan(rd));
                        var p = rd + 2;
                        value = $"{pref} {ReadName(msg, ref p)}";
                    }
                    break;
                case "SRV":
                    {
                        Need(msg, rd, 6);
                        var prio = BinaryPrimitives.ReadUInt16BigEndian(msg.AsSpan(rd));
                        var weight = BinaryPrimitives.ReadUInt16BigEndian(msg.AsSpan(rd + 2));
                        var port = BinaryPrimitives.ReadUInt16BigEndian(msg.AsSpan(rd + 4));
                        var p = rd + 6;
                        value = $"{prio} {weight} {port} {ReadName(msg, ref p)}";
                    }
                    break;
                default: // TXT: Folge von Längen-Strings
                    {
                        var sb = new StringBuilder();
                        var p = rd;
                        while (p < rd + len)
                        {
                            var l = msg[p++];
                            if (p + l > rd + len) throw new FormatException("TXT-Eintrag kaputt");
                            sb.Append(Encoding.UTF8.GetString(msg, p, l));
                            p += l;
                        }
                        value = sb.ToString();
                    }
                    break;
            }
            answers.Add(new Answer(typeName, owner, ttl, Clean(value)));
        }
        return new Response(flags & 0xF, (flags & 0x0200) != 0, answers);
    }

    private static void Need(byte[] msg, int pos, int n)
    {
        if (pos < 0 || pos + n > msg.Length) throw new FormatException("Antwort abgeschnitten");
    }

    // Name mit Kompression (Zeiger 0xC0). Höchstens 32 Sprünge, 255 Zeichen.
    private static string ReadName(byte[] msg, ref int pos)
    {
        var labels = new List<string>();
        var p = pos;
        var jumped = false;
        var jumps = 0;
        while (true)
        {
            Need(msg, p, 1);
            var len = msg[p];
            if (len == 0) { p++; break; }
            if ((len & 0xC0) == 0xC0)
            {
                Need(msg, p, 2);
                if (++jumps > 32) throw new FormatException("Namensschleife");
                var target = ((len & 0x3F) << 8) | msg[p + 1];
                if (!jumped) { pos = p + 2; jumped = true; }
                p = target;
                continue;
            }
            if ((len & 0xC0) != 0) throw new FormatException("Ungültiges Label");
            Need(msg, p + 1, len);
            labels.Add(Encoding.ASCII.GetString(msg, p + 1, len));
            p += 1 + len;
            if (labels.Sum(l => l.Length + 1) > 255) throw new FormatException("Name zu lang");
        }
        if (!jumped) pos = p;
        return labels.Count == 0 ? "." : string.Join(".", labels);
    }

    // Steuerzeichen raus (TXT kann alles enthalten), Länge begrenzen.
    private static string Clean(string s)
    {
        var t = new string(s.Select(c => char.IsControl(c) ? ' ' : c).ToArray());
        return t.Length <= 500 ? t : t[..499] + "…";
    }
}
