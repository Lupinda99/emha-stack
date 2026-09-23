using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text.RegularExpressions;

namespace Emha.Collector.Tools;

// Netzwerk-Knoten (Masterplan Kap. 106–108): ein Agent am Standort erledigt, was ein agentloses
// Gerät selbst nicht kann — aufwecken (Wake-on-LAN) und das lokale Netz nach Geräten absuchen, die
// noch nicht dokumentiert sind (Ping, ARP, Namensauflösung, optional SNMP-Name).
[SupportedOSPlatform("windows")]
internal static class NetworkTools
{
    private static readonly Regex Mac = new("^([0-9A-Fa-f]{2}[:-]?){5}[0-9A-Fa-f]{2}$", RegexOptions.Compiled);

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
        foreach (var (ip, mask) in LocalNetworks()) targets.Add(Broadcast(ip, mask));
        using var udp = new UdpClient { EnableBroadcast = true };
        var sent = 0;
        foreach (var t in targets.Distinct())
            foreach (var port in new[] { 9, 7 })
            {
                try { udp.Send(packet, packet.Length, new IPEndPoint(t, port)); sent++; } catch { }
            }
        return new(sent > 0, sent > 0 ? 0 : 1, $"Weckruf an {mac} gesendet ({sent} Pakete)");
    }

    // Netz absuchen. cidr: höchstens /22 (1022 Adressen) — mehr ist kein Standort, sondern ein Fehler.
    public static async Task<CommandRunner.Outcome> ScanAsync(string cidr, string community, CancellationToken ct)
    {
        IPAddress network; int prefix;
        if (string.IsNullOrWhiteSpace(cidr))
        {
            var local = LocalNetworks().FirstOrDefault();
            if (local.Item1 is null) return new(false, 2, "Kein lokales IPv4-Netz gefunden");
            prefix = Math.Max(22, MaskBits(local.Item2));
            network = NetworkOf(local.Item1, prefix);
        }
        else
        {
            var parts = cidr.Split('/');
            if (parts.Length != 2 || !IPAddress.TryParse(parts[0], out var ip) || ip.AddressFamily != AddressFamily.InterNetwork
                || !int.TryParse(parts[1], out prefix) || prefix < 22 || prefix > 30)
                return new(false, 2, "Netz als a.b.c.d/22 bis /30 angeben");
            network = NetworkOf(ip, prefix);
        }
        var hosts = Hosts(network, prefix).ToList();
        var found = new System.Collections.Concurrent.ConcurrentBag<Dictionary<string, object?>>();
        using var gate = new SemaphoreSlim(64);
        await Task.WhenAll(hosts.Select(async h =>
        {
            await gate.WaitAsync(ct);
            try
            {
                using var ping = new Ping();
                var reply = await ping.SendPingAsync(h, 800);
                var mac = ArpMac(h);
                if (reply.Status != IPStatus.Success && mac.Length == 0) return;
                var name = "";
                try { name = (await Dns.GetHostEntryAsync(h.ToString(), ct)).HostName; } catch { }
                if (name == h.ToString()) name = "";   // ohne PTR-Eintrag kommt die Adresse selbst zurück
                var snmp = community.Length > 0 ? await SnmpSysAsync(h, community) : ("", "");
                found.Add(new()
                {
                    ["ip"] = h.ToString(), ["mac"] = mac, ["name"] = name, ["ping"] = reply.Status == IPStatus.Success,
                    ["rttMs"] = reply.Status == IPStatus.Success ? reply.RoundtripTime : null,
                    ["snmpName"] = snmp.Item1, ["snmpDescr"] = snmp.Item2,
                });
            }
            catch { }
            finally { gate.Release(); }
        }));
        var list = found.OrderBy(f => IpKey((string)f["ip"]!)).ToList();
        return new(true, 0, $"{list.Count} Geräte in {network}/{prefix}", new { network = $"{network}/{prefix}", devices = list });
    }

    private static uint IpKey(string ip) { var b = IPAddress.Parse(ip).GetAddressBytes(); return (uint)(b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]); }

    private static IEnumerable<(IPAddress, IPAddress)> LocalNetworks()
    {
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up || nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            foreach (var u in nic.GetIPProperties().UnicastAddresses)
                if (u.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(u.Address) && u.IPv4Mask is not null
                    && !u.Address.ToString().StartsWith("169.254."))
                    yield return (u.Address, u.IPv4Mask);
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

    // MAC über die ARP-Tabelle (SendARP) — funktioniert nur im selben Segment, genau dort, wo ein
    // Standort-Agent sucht.
    private static string ArpMac(IPAddress ip)
    {
        try
        {
            var mac = new byte[6];
            var len = mac.Length;
            var dest = BitConverter.ToInt32(ip.GetAddressBytes(), 0);
            if (SendARP(dest, 0, mac, ref len) != 0 || len != 6) return "";
            return string.Join(":", mac.Select(b => b.ToString("X2")));
        }
        catch { return ""; }
    }

    [DllImport("iphlpapi.dll", ExactSpelling = true)]
    private static extern int SendARP(int destIp, int srcIp, byte[] macAddr, ref int physicalAddrLen);

    // Minimales SNMPv2c-GET auf sysName.0 und sysDescr.0 — genug, um einen Drucker, Switch oder
    // eine USV zu erkennen. Kein SNMP-Paket: ein Request, eine Antwort, eigene BER-Kodierung.
    private static async Task<(string, string)> SnmpSysAsync(IPAddress ip, string community)
    {
        try
        {
            using var udp = new UdpClient();
            udp.Client.ReceiveTimeout = 800;
            var req = SnmpGet(community, new[] { new byte[] { 43, 6, 1, 2, 1, 1, 5, 0 }, new byte[] { 43, 6, 1, 2, 1, 1, 1, 0 } });
            await udp.SendAsync(req, req.Length, new IPEndPoint(ip, 161));
            var task = udp.ReceiveAsync();
            if (await Task.WhenAny(task, Task.Delay(800)) != task) return ("", "");
            var strings = BerStrings(task.Result.Buffer);
            // Die ersten beiden OCTET STRINGs sind die Community, danach kommen die Werte.
            return (strings.Count > 1 ? strings[1] : "", strings.Count > 2 ? strings[2] : "");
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
        return Tlv(0x30, Tlv(0x02, new byte[] { 1 }).Concat(Tlv(0x04, System.Text.Encoding.ASCII.GetBytes(community))).Concat(pdu).ToArray());
    }

    private static List<string> BerStrings(byte[] data)
    {
        var result = new List<string>();
        void Walk(int pos, int end)
        {
            while (pos < end && pos + 2 <= data.Length)
            {
                var tag = data[pos++];
                int len = data[pos++];
                if ((len & 0x80) != 0) { var n = len & 0x7F; len = 0; for (var i = 0; i < n && pos < data.Length; i++) len = (len << 8) | data[pos++]; }
                if (pos + len > data.Length) return;
                if (tag == 0x04) result.Add(System.Text.Encoding.UTF8.GetString(data, pos, len).Trim('\0').Trim());
                else if (tag == 0x30 || (tag & 0xA0) == 0xA0) Walk(pos, pos + len);
                pos += len;
            }
        }
        Walk(0, data.Length);
        return result;
    }
}
