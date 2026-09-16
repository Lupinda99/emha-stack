using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.Versioning;
using Emha.Collector.Model;

namespace Emha.Collector.Collectors;

// IP-Adressen, MACs, Gateway, DNS-Server und ein Hinweis auf den genutzten Adressbereich.
//
// Bewusst über System.Net.NetworkInformation statt über WMI: die Klasse liefert dasselbe, braucht
// keine erhöhten Rechte und hat nicht das Timeout-Verhalten des WMI-Netzwerkproviders.
[SupportedOSPlatform("windows")]
internal static class NetworkCollector
{
    public static void Fill(ServerInfo server, NetworkInfo network)
    {
        var gateways = new List<string>();
        var dnsServers = new List<string>();
        IPAddress? primary = null;
        int primaryPrefix = 24;

        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up) continue;
            if (nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            if (nic.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;

            // Hyper-V-Switches, VPN-Adapter und Docker-Bridges melden sich als ganz normale
            // Schnittstellen. Ihre Adressen gehören nicht in die Gerätedokumentation — sonst steht
            // beim Hyper-V-Host irgendwann die IP eines internen Switches als seine eigene.
            var desc = nic.Description ?? "";
            if (LooksVirtual(desc) || LooksVirtual(nic.Name ?? "")) continue;

            var props = nic.GetIPProperties();

            var mac = FormatMac(nic.GetPhysicalAddress());
            if (mac.Length > 0 && !server.MacAddresses.Contains(mac)) server.MacAddresses.Add(mac);

            foreach (var ua in props.UnicastAddresses)
            {
                if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                if (IPAddress.IsLoopback(ua.Address)) continue;
                var ip = ua.Address.ToString();
                // 169.254.x.x ist eine APIPA-Adresse: sie bedeutet "DHCP nicht erreicht" und
                // beschreibt kein Netz, in dem das Gerät wirklich steht.
                if (ip.StartsWith("169.254.", StringComparison.Ordinal)) continue;

                if (!server.IpAddresses.Contains(ip)) server.IpAddresses.Add(ip);
                if (primary is null)
                {
                    primary = ua.Address;
                    primaryPrefix = SafePrefixLength(ua);
                }
            }

            foreach (var gw in props.GatewayAddresses)
            {
                if (gw.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                var g = gw.Address.ToString();
                if (g != "0.0.0.0" && !gateways.Contains(g)) gateways.Add(g);
            }

            foreach (var dns in props.DnsAddresses)
            {
                if (dns.AddressFamily != AddressFamily.InterNetwork) continue;
                var d = dns.ToString();
                if (!dnsServers.Contains(d)) dnsServers.Add(d);
            }
        }

        network.Gateway = string.Join(", ", gateways);
        network.Dns = string.Join(", ", dnsServers);
        if (primary is not null) network.IpRangeHint = DescribeRange(primary, primaryPrefix);
    }

    private static bool LooksVirtual(string text) =>
        text.Contains("Hyper-V", StringComparison.OrdinalIgnoreCase)
        || text.Contains("Virtual Switch", StringComparison.OrdinalIgnoreCase)
        || text.Contains("VMware", StringComparison.OrdinalIgnoreCase)
        || text.Contains("VirtualBox", StringComparison.OrdinalIgnoreCase)
        || text.Contains("Loopback", StringComparison.OrdinalIgnoreCase)
        || text.Contains("TAP-", StringComparison.OrdinalIgnoreCase)
        || text.Contains("Docker", StringComparison.OrdinalIgnoreCase)
        || text.Contains("WSL", StringComparison.OrdinalIgnoreCase)
        || text.Contains("Bluetooth", StringComparison.OrdinalIgnoreCase);

    // PrefixLength wirft auf manchen älteren Windows-Versionen eine PlatformNotSupportedException,
    // statt einfach einen Wert zu liefern. /24 ist in den hier relevanten Netzen die weitaus
    // häufigste Maske und als Anhaltswert allemal besser als ein Absturz.
    private static int SafePrefixLength(UnicastIPAddressInformation ua)
    {
        try
        {
            var len = ua.PrefixLength;
            return len is > 0 and <= 32 ? len : 24;
        }
        catch
        {
            return 24;
        }
    }

    // doku führt "IP-Adressbereich" als Freitext. "10.0.1.0/24 (10.0.1.1 - 10.0.1.254)" ist die
    // Form, die ein Mensch beim Lesen sofort einordnen kann.
    private static string DescribeRange(IPAddress address, int prefix)
    {
        var bytes = address.GetAddressBytes();
        var addr = ((uint)bytes[0] << 24) | ((uint)bytes[1] << 16) | ((uint)bytes[2] << 8) | bytes[3];
        var mask = prefix == 0 ? 0u : uint.MaxValue << (32 - prefix);
        var net = addr & mask;
        var bcast = net | ~mask;

        static string Fmt(uint v) => $"{(v >> 24) & 255}.{(v >> 16) & 255}.{(v >> 8) & 255}.{v & 255}";

        if (prefix >= 31) return $"{Fmt(net)}/{prefix}";
        return $"{Fmt(net)}/{prefix} ({Fmt(net + 1)} - {Fmt(bcast - 1)})";
    }

    private static string FormatMac(PhysicalAddress mac)
    {
        var bytes = mac.GetAddressBytes();
        // doku speichert MACs durchgängig als Großbuchstaben mit Doppelpunkten — die MAC ist der
        // Schlüssel, über den sich die Importquellen finden, und muss deshalb überall identisch
        // formatiert sein (siehe normalizeMac in windows-import.js).
        return bytes.Length != 6 ? "" : string.Join(":", bytes.Select(b => b.ToString("X2")));
    }
}
