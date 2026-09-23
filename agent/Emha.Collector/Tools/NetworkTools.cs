using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Text;
using System.Text.RegularExpressions;

namespace Emha.Collector.Tools;

// Netzwerk-Knoten (Masterplan Kap. 106–108): ein Agent am Standort erledigt, was ein agentloses
// Gerät selbst nicht kann — aufwecken (Wake-on-LAN) und das lokale Netz nach Geräten absuchen, die
// noch nicht dokumentiert sind (Ping, ARP, Namensauflösung, optional SNMP-Name).
[SupportedOSPlatform("windows")]
internal static class NetworkTools
{
    private static readonly Regex Mac = new("^([0-9A-Fa-f]{2}[:-]?){5}[0-9A-Fa-f]{2}$", RegexOptions.Compiled);
    private static readonly Regex ArpLine = new(@"^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F]{2}(?:-[0-9a-fA-F]{2}){5})\s", RegexOptions.Compiled | RegexOptions.Multiline);

    // Magic Packet: 6 × 0xFF, dann 16 × die MAC. An die allgemeine Broadcast-Adresse und an die
    // Broadcast-Adresse jedes eigenen Netzes, Ports 7 und 9 — Router lassen nur eines davon durch.
    public static CommandRunner.Outcome WakeOnLan(string mac)
    {
        if (!Mac.IsMatch(mac)) return new(false, 2, "Ungültige MAC-Adresse");
        var bytes = Convert.FromHexString(Regex.Replace(mac, "[:-]", ""));
        var packet = new byte[6 + 16 * 6];
        for (var i = 0; i < 6; i++) packet[i] = 0xFF;
        for (var i = 0; i < 16; i++) Buffer.BlockCopy(bytes, 0, packet, 6 + i * 6, 6);
        var targets = new List<IPAddress> { IPAddress.Broadcast };
        foreach (var n in LocalNetworks()) targets.Add(Broadcast(n.Address, n.Mask));
        using var udp = new UdpClient { EnableBroadcast = true };
        var sent = 0;
        foreach (var t in targets.Distinct())
            foreach (var port in new[] { 9, 7 })
            {
                try { udp.Send(packet, packet.Length, new IPEndPoint(t, port)); sent++; } catch { }
            }
        return new(sent > 0, sent > 0 ? 0 : 1, $"Weckruf an {mac} gesendet ({sent} Pakete)");
    }

    // Netz absuchen. Nur private Netze (RFC 1918, 100.64/10) und höchstens /22 (1022 Adressen) — ein
    // Standort-Agent sucht sein LAN ab, keine fremden Adressbereiche im Internet.
    //
    // Ablauf: 1. alle Adressen anpingen (Windows löst dabei per ARP auf, auch wenn das Gerät ICMP
    // blockt), 2. die ARP-Tabelle EINMAL lesen, 3. nur für Treffer Namen und SNMP abfragen. Kein
    // synchrones SendARP je Adresse — das hielt Threadpool-Threads fest und verzögerte Heartbeat und
    // Long-Poll des Agenten (Review 2026-09-23).
    public static async Task<CommandRunner.Outcome> ScanAsync(string cidr, string community, CancellationToken ct)
    {
        IPAddress network; int prefix;
        if (string.IsNullOrWhiteSpace(cidr))
        {
            // Der Adapter mit Standardgateway ist das LAN; Hyper-V- und VPN-Adapter haben meist keins.
            var local = LocalNetworks().OrderByDescending(n => n.HasGateway).FirstOrDefault();
            if (local.Address is null) return new(false, 2, "Kein lokales IPv4-Netz gefunden");
            var bits = MaskBits(local.Mask);
            if (bits > 30) return new(false, 2, $"Das lokale Netz ({local.Address}/{bits}) ist zu klein für eine Suche — bitte ein Netz angeben");
            prefix = Math.Max(22, bits);
            network = NetworkOf(local.Address, prefix);
        }
        else
        {
            var parts = cidr.Split('/');
            if (parts.Length != 2 || !IPAddress.TryParse(parts[0], out var ip) || ip.AddressFamily != AddressFamily.InterNetwork
                || !int.TryParse(parts[1], out prefix) || prefix < 22 || prefix > 30)
                return new(false, 2, "Netz als a.b.c.d/22 bis /30 angeben");
            network = NetworkOf(ip, prefix);
        }
        if (!IsPrivate(network)) return new(false, 2, $"{network}/{prefix} ist kein privates Netz — gesucht wird nur im LAN");

        var hosts = Hosts(network, prefix).ToList();
        var alive = new System.Collections.Concurrent.ConcurrentDictionary<string, long>();
        using (var gate = new SemaphoreSlim(64))
        {
            await Task.WhenAll(hosts.Select(async h =>
            {
                await gate.WaitAsync(ct);
                try
                {
                    using var ping = new Ping();
                    var reply = await ping.SendPingAsync(h, 800);
                    if (reply.Status == IPStatus.Success) alive[h.ToString()] = reply.RoundtripTime;
                }
                catch { }
                finally { gate.Release(); }
            }));
        }

        var inRange = new HashSet<string>(hosts.Select(h => h.ToString()));
        var arp = ReadArpTable().Where(kv => inRange.Contains(kv.Key)).ToDictionary(kv => kv.Key, kv => kv.Value);
        var found = alive.Keys.Union(arp.Keys).ToList();

        var devices = new System.Collections.Concurrent.ConcurrentBag<Dictionary<string, object?>>();
        using (var gate = new SemaphoreSlim(32))
        {
            await Task.WhenAll(found.Select(async ip =>
            {
                await gate.WaitAsync(ct);
                try
                {
                    var name = "";
                    try { name = (await Dns.GetHostEntryAsync(ip, ct)).HostName; } catch { }
                    if (name == ip) name = "";   // ohne PTR-Eintrag kommt die Adresse selbst zurück
                    var snmp = community.Length > 0 ? await SnmpSysAsync(IPAddress.Parse(ip), community) : ("", "");
                    var pinged = alive.TryGetValue(ip, out var rtt);
                    devices.Add(new()
                    {
                        ["ip"] = ip, ["mac"] = arp.TryGetValue(ip, out var mac) ? mac : "", ["name"] = name, ["ping"] = pinged,
                        ["rttMs"] = pinged ? rtt : null, ["snmpName"] = snmp.Item1, ["snmpDescr"] = snmp.Item2,
                    });
                }
                catch { }
                finally { gate.Release(); }
            }));
        }
        var list = devices.OrderBy(f => IpKey((string)f["ip"]!)).ToList();
        return new(true, 0, $"{list.Count} Geräte in {network}/{prefix}", new { network = $"{network}/{prefix}", devices = list });
    }

    // ARP-Tabelle über arp.exe (sprachunabhängig: nur Adresse und MAC werden gelesen). Broadcast-
    // und Multicast-Einträge fallen weg.
    private static Dictionary<string, string> ReadArpTable()
    {
        var result = new Dictionary<string, string>();
        try
        {
            var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "arp.exe"), "-a")
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
            };
            using var p = Process.Start(psi)!;
            var output = p.StandardOutput.ReadToEnd();
            p.WaitForExit(10000);
            foreach (Match m in ArpLine.Matches(output))
            {
                var mac = m.Groups[2].Value.ToUpperInvariant().Replace('-', ':');
                if (mac == "FF:FF:FF:FF:FF:FF" || mac.StartsWith("01:00:5E")) continue;
                result[m.Groups[1].Value] = mac;
            }
        }
        catch { }
        return result;
    }

    private static bool IsPrivate(IPAddress ip)
    {
        var b = ip.GetAddressBytes();
        return b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168) || (b[0] == 100 && b[1] >= 64 && b[1] <= 127);
    }

    private static uint IpKey(string ip) { var b = IPAddress.Parse(ip).GetAddressBytes(); return (uint)(b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]); }

    private readonly record struct LocalNet(IPAddress Address, IPAddress Mask, bool HasGateway);

    private static IEnumerable<LocalNet> LocalNetworks()
    {
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up || nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            var props = nic.GetIPProperties();
            var hasGateway = props.GatewayAddresses.Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any));
            foreach (var u in props.UnicastAddresses)
                if (u.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(u.Address) && u.IPv4Mask is not null
                    && !u.Address.ToString().StartsWith("169.254."))
                    yield return new LocalNet(u.Address, u.IPv4Mask, hasGateway);
        }
    }

    private static int MaskBits(IPAddress mask) => mask.GetAddressBytes().Sum(b => Convert.ToString(b, 2).Count(c => c == '1'));

    private static IPAddress NetworkOf(IPAddress ip, int prefix)
    {
        var v = IpKey(ip.ToString()) & (prefix == 0 ? 0 : uint.MaxValue << (32 - prefix));
        return new IPAddress(new[] { (byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v });
    }

    private static IPAddress Broadcast(IPAddress ip, IPAddress mask)
    {
        var a = ip.GetAddressBytes(); var m = mask.GetAddressBytes();
        return new IPAddress(a.Select((b, i) => (byte)(b | ~m[i])).ToArray());
    }

    private static IEnumerable<IPAddress> Hosts(IPAddress network, int prefix)
    {
        var start = IpKey(network.ToString());
        var count = (uint)1 << (32 - prefix);
        for (uint i = 1; i < count - 1; i++)
        {
            var v = start + i;
            yield return new IPAddress(new[] { (byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v });
        }
    }

    // Minimales SNMPv2c-GET auf sysName.0 und sysDescr.0 — genug, um einen Drucker, Switch oder
    // eine USV zu erkennen. Kein SNMP-Paket: ein Request, eine Antwort, eigene BER-Kodierung.
    private static readonly byte[] OidSysName = { 43, 6, 1, 2, 1, 1, 5, 0 };
    private static readonly byte[] OidSysDescr = { 43, 6, 1, 2, 1, 1, 1, 0 };

    private static async Task<(string, string)> SnmpSysAsync(IPAddress ip, string community)
    {
        try
        {
            using var udp = new UdpClient();
            var req = SnmpGet(community, new[] { OidSysName, OidSysDescr });
            await udp.SendAsync(req, req.Length, new IPEndPoint(ip, 161));
            var task = udp.ReceiveAsync();
            if (await Task.WhenAny(task, Task.Delay(800)) != task) return ("", "");
            var values = VarBinds(task.Result.Buffer);
            string Get(byte[] oid) => values.FirstOrDefault(v => v.Oid.AsSpan().SequenceEqual(oid)).Value ?? "";
            return (Get(OidSysName), Get(OidSysDescr));
        }
        catch { return ("", ""); }
    }

    private static byte[] Tlv(byte tag, byte[] v)
    {
        var len = v.Length < 128 ? new[] { (byte)v.Length } : new[] { (byte)0x82, (byte)(v.Length >> 8), (byte)v.Length };
        return new[] { tag }.Concat(len).Concat(v).ToArray();
    }

    private static byte[] SnmpGet(string community, byte[][] oids)
    {
        var binds = oids.Select(o => Tlv(0x30, Tlv(0x06, o).Concat(new byte[] { 0x05, 0x00 }).ToArray())).SelectMany(x => x).ToArray();
        var pdu = Tlv(0xA0, Tlv(0x02, new byte[] { 1 }).Concat(Tlv(0x02, new byte[] { 0 })).Concat(Tlv(0x02, new byte[] { 0 })).Concat(Tlv(0x30, binds)).ToArray());
        return Tlv(0x30, Tlv(0x02, new byte[] { 1 }).Concat(Tlv(0x04, Encoding.ASCII.GetBytes(community))).Concat(pdu).ToArray());
    }

    // Varbinds aus der Antwort: je OID der darauf folgende OCTET-STRING-Wert. Eine Antwort ohne Wert
    // (noSuchObject 0x80) liefert für diese OID nichts — die Zuordnung hängt an der OID, nicht an der
    // Reihenfolge. Die Antwort kommt von einem beliebigen Gerät im Netz: Längen werden gegen die
    // Grenzen geprüft (höchstens 2 Längenbytes, nie negativ) und die Tiefe begrenzt — eine
    // präparierte Antwort darf keine Endlosschleife im SYSTEM-Dienst auslösen (Review 2026-09-23).
    internal static List<(byte[] Oid, string Value)> VarBinds(byte[] data)
    {
        var result = new List<(byte[], string)>();
        byte[]? lastOid = null;
        void Walk(int pos, int end, int depth)
        {
            if (depth > 8) return;
            while (pos + 2 <= end)
            {
                var tag = data[pos++];
                int len = data[pos++];
                if ((len & 0x80) != 0)
                {
                    var n = len & 0x7F;
                    if (n < 1 || n > 2 || pos + n > end) return;
                    len = 0;
                    for (var i = 0; i < n; i++) len = (len << 8) | data[pos++];
                }
                if (len < 0 || len > end - pos) return;
                if (tag == 0x06) lastOid = data[pos..(pos + len)];
                else if (tag == 0x04 && lastOid is not null)
                {
                    result.Add((lastOid, Encoding.UTF8.GetString(data, pos, len).Replace("\0", "").Trim()));
                    lastOid = null;
                }
                else if (tag == 0x30 || (tag & 0xE0) == 0xA0) Walk(pos, pos + len, depth + 1);
                pos += len;
            }
        }
        Walk(0, data.Length, 0);
        return result;
    }
}
