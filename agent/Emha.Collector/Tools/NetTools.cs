using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using Emha.Collector.Core;

namespace Emha.Collector.Tools;

// Netzwerk-Diagnose (Agent 2.9, Abgleich Nr. 17): NET_NSLOOKUP, NET_TRACEROUTE und die Probe dns_resolve.
// Ohne nslookup.exe/tracert.exe und ohne Shell: DNS als UDP-Paket (Core/DnsWire.cs), Traceroute als Ping
// mit steigender TTL. Jede Stufe hat ein Zeitlimit; die Eingaben prüft DnsWire bzw. die Host-Regel.
[SupportedOSPlatform("windows")]
internal static class NetTools
{
    private static readonly TimeSpan QueryTimeout = TimeSpan.FromSeconds(3);

    // DNS-Server des Geräts (aktive Adapter, IPv4 zuerst), höchstens drei.
    private static List<IPAddress> SystemServers()
    {
        try
        {
            return NetworkInterface.GetAllNetworkInterfaces()
                .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback)
                .SelectMany(n => n.GetIPProperties().DnsAddresses)
                .Where(a => !(a.AddressFamily == AddressFamily.InterNetworkV6 && a.IsIPv6SiteLocal)) // fec0::… Platzhalter
                .Distinct()
                .OrderBy(a => a.AddressFamily == AddressFamily.InterNetwork ? 0 : 1)
                .Take(3).ToList();
        }
        catch { return new List<IPAddress>(); }
    }

    private sealed record Lookup(DnsWire.Response? Response, string Server, long Ms, string Error);

    private static async Task<Lookup> QueryAsync(string name, string type, string server, CancellationToken ct)
    {
        var servers = server.Length > 0 ? new List<IPAddress> { IPAddress.Parse(server) } : SystemServers();
        if (servers.Count == 0) return new(null, "", 0, "Kein DNS-Server auf dem Gerät eingerichtet");
        var qname = DnsWire.QueryName(name, type);
        var code = DnsWire.TypeCode(type)!.Value;
        var lastError = "";
        foreach (var ip in servers)
        {
            var id = (ushort)RandomNumberGenerator.GetInt32(0, 65536);
            var query = DnsWire.BuildQuery(id, qname, code);
            var sw = Stopwatch.StartNew();
            try
            {
                using var udp = new UdpClient(ip.AddressFamily);
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                cts.CancelAfter(QueryTimeout);
                var target = new IPEndPoint(ip, 53);
                await udp.SendAsync(query, target, cts.Token);
                while (true)
                {
                    var r = await udp.ReceiveAsync(cts.Token);
                    if (!r.RemoteEndPoint.Address.Equals(ip) || r.RemoteEndPoint.Port != 53) continue;
                    DnsWire.Response resp;
                    try { resp = DnsWire.Parse(r.Buffer, id); }
                    catch (FormatException ex) when (ex.Message == "Falsche Antwort-ID") { continue; }
                    return new(resp, ip.ToString(), sw.ElapsedMilliseconds, "");
                }
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested) { lastError = $"{ip}: keine Antwort in {QueryTimeout.TotalSeconds:0} s"; }
            catch (FormatException ex) { lastError = $"{ip}: {ex.Message}"; }
            catch (SocketException ex) { lastError = $"{ip}: {ex.SocketErrorCode}"; }
        }
        return new(null, servers[^1].ToString(), 0, lastError);
    }

    public static async Task<CommandRunner.Outcome> NsLookupAsync(string name, string type, string server, CancellationToken ct)
    {
        type = type.Length == 0 ? "A" : type;
        var why = DnsWire.InputError(name, type, server);
        if (why.Length > 0) return new(false, 2, why);
        var r = await QueryAsync(name, type, server, ct);
        if (r.Response is null) return new(false, 1, $"Keine Antwort: {r.Error}");
        var rc = DnsWire.RcodeText(r.Response.Rcode);
        var answers = r.Response.Answers.Select(a => new { type = a.Type, name = a.Name, ttl = a.Ttl, value = a.Value }).ToList();
        var data = new { name, type, server = r.Server, ms = r.Ms, rcode = r.Response.Rcode, error = rc, truncated = r.Response.Truncated, answers };
        var text = rc.Length > 0
            ? $"{name} ({type}) über {r.Server}: {rc}"
            : $"{name} ({type}) über {r.Server}: {answers.Count} Antwort(en) in {r.Ms} ms{(r.Response.Truncated ? " (gekürzt)" : "")}";
        // NXDOMAIN ist eine gültige Antwort, kein Fehlschlag des Werkzeugs.
        return new(true, 0, text, data);
    }

    public static async Task<ProbeResult> DnsProbeAsync(string name, string type)
    {
        type = type.Length == 0 ? "A" : type;
        var why = DnsWire.InputError(name, type, "");
        if (why.Length > 0) return new ProbeResult { Error = why };
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        var r = await QueryAsync(name, type, "", cts.Token);
        if (r.Response is null) return new ProbeResult { Ok = false, Error = Short(r.Error) };
        var rc = DnsWire.RcodeText(r.Response.Rcode);
        if (rc.Length > 0) return new ProbeResult { Ok = false, Ms = r.Ms, Error = rc };
        var values = r.Response.Answers.Where(a => a.Type == type).Select(a => a.Value).ToList();
        return new ProbeResult { Ok = values.Count > 0, Ms = r.Ms, N = values.Count, Last = Short(string.Join(", ", values)), Error = values.Count == 0 ? "keine Antwort dieses Typs" : null };
    }

    public static async Task<CommandRunner.Outcome> TracerouteAsync(string host, int maxHops, CancellationToken ct)
    {
        if (!ProbeTools.HostValid(host)) return new(false, 2, "Ungültiger Host");
        maxHops = Math.Clamp(maxHops <= 0 ? 30 : maxHops, 1, 30);
        IPAddress target;
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(10));
            target = IPAddress.TryParse(host, out var lit) ? lit : (await Dns.GetHostAddressesAsync(host, AddressFamily.InterNetwork, cts.Token)).First();
        }
        catch (Exception ex) when (ex is SocketException or InvalidOperationException or OperationCanceledException)
        {
            return new(false, 1, $"{host} nicht auflösbar");
        }
        var hops = new List<object>();
        var reached = false;
        var buffer = new byte[32];
        using var ping = new Ping();
        for (var ttl = 1; ttl <= maxHops && !ct.IsCancellationRequested; ttl++)
        {
            var sw = Stopwatch.StartNew();
            PingReply? reply = null;
            try { reply = await ping.SendPingAsync(target, 1500, buffer, new PingOptions(ttl, true)); }
            catch (PingException) { }
            var ms = sw.ElapsedMilliseconds;
            if (reply is null || reply.Status == IPStatus.TimedOut)
                hops.Add(new { hop = ttl, address = (string?)null, ms = (long?)null, status = "keine Antwort" });
            else if (reply.Status is IPStatus.TtlExpired or IPStatus.TimeExceeded)
                hops.Add(new { hop = ttl, address = (string?)reply.Address.ToString(), ms = (long?)ms, status = "weiter" });
            else if (reply.Status == IPStatus.Success)
            {
                hops.Add(new { hop = ttl, address = (string?)reply.Address.ToString(), ms = (long?)reply.RoundtripTime, status = "Ziel" });
                reached = true;
                break;
            }
            else
            {
                hops.Add(new { hop = ttl, address = (string?)reply.Address?.ToString(), ms = (long?)ms, status = reply.Status.ToString() });
                break;
            }
        }
        var text = reached ? $"{host} ({target}) nach {hops.Count} Sprüngen erreicht" : $"{host} ({target}) nicht erreicht ({hops.Count} Sprünge)";
        return new(true, 0, text, new { host, address = target.ToString(), reached, hops });
    }

    private static string Short(string s) => s.Length <= 200 ? s : s[..199] + "…";
}
