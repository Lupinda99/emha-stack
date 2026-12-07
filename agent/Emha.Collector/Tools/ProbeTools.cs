using System.Diagnostics;
using System.Diagnostics.Eventing.Reader;
using System.Net.NetworkInformation;
using System.Net.Security;
using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Emha.Collector.Tools;

// Checks, die der Agent selbst ausführt (seit 2.6, Masterplan Kap. 66): Ereignisanzeige, Ping,
// TCP-Port, HTTP(S), Zertifikatsablauf. Der Agent MISST nur (Anzahl, Millisekunden, Statuscode,
// Tage) — ob das ein Fehlschlag ist, entscheidet der Server anhand der Check-Parameter. So bleibt
// eine Schwelle änderbar, ohne dass jeder Agent neu gebaut werden muss.
//
// Läuft mit jedem Messwertpaket (alle 5 min), alle Proben parallel, jede mit eigener Zeitgrenze.
[SupportedOSPlatform("windows")]
internal static class ProbeTools
{
    private static readonly Regex HostRe = new(@"^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$", RegexOptions.Compiled);
    public static bool HostValid(string? host) => host is not null && HostRe.IsMatch(host);
    private static readonly Regex LogRe = new(@"^[A-Za-z0-9 _./\-]{1,120}$", RegexOptions.Compiled);
    private static readonly Regex SourceRe = new(@"^[A-Za-z0-9 _.()\-]{1,120}$", RegexOptions.Compiled);

    public static Dictionary<string, ProbeResult> RunAll(List<Watch.Probe> probes)
    {
        var results = new System.Collections.Concurrent.ConcurrentDictionary<string, ProbeResult>();
        var tasks = probes.Select(p => Task.Run(async () =>
        {
            try { results[p.Key] = await RunOneAsync(p); }
            catch (Exception ex) { results[p.Key] = new ProbeResult { Error = Short(ex.Message) }; }
        })).ToArray();
        Task.WaitAll(tasks, TimeSpan.FromSeconds(60));
        return new Dictionary<string, ProbeResult>(results);
    }

    private static async Task<ProbeResult> RunOneAsync(Watch.Probe p)
    {
        string S(string n) => p.Params.ValueKind == JsonValueKind.Object && p.Params.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
        int? I(string n) => p.Params.ValueKind == JsonValueKind.Object && p.Params.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var i) ? i : null;
        return p.Type switch
        {
            "eventlog_match" => EventLog(S("log"), S("source"), I("eventId"), S("level"), Math.Clamp(I("minutes") ?? 15, 5, 1440)),
            "ping_host" => await PingAsync(S("host")),
            "tcp_port" => await PortAsync(S("host"), I("port") ?? 0),
            "http_check" => await HttpAsync(S("url"), S("contains")),
            "cert_expiry" => await CertAsync(S("host"), I("port") ?? 443),
            // Agent 2.9 (Abgleich Nr. 15): Zertifikat im eigenen Speicher (CertTools.Probe).
            "local_cert_expiry" => CertTools.Probe(S("store"), S("subjectContains")),
            // Agent 2.9 (Abgleich Nr. 17): Namensauflösung über die DNS-Server des Geräts.
            "dns_resolve" => await NetTools.DnsProbeAsync(S("name"), S("recordType")),
            _ => new ProbeResult { Error = "Unbekannte Probe" },
        };
    }

    // Anzahl passender Ereignisse in den letzten N Minuten, dazu die jüngste Meldung (gekürzt).
    private static ProbeResult EventLog(string log, string source, int? eventId, string level, int minutes)
    {
        if (!LogRe.IsMatch(log)) return new ProbeResult { Error = "Ungültiges Protokoll" };
        if (source.Length > 0 && !SourceRe.IsMatch(source)) return new ProbeResult { Error = "Ungültige Quelle" };
        var conds = new List<string> { $"TimeCreated[timediff(@SystemTime) <= {minutes * 60000L}]" };
        if (eventId is > 0 and <= 65535) conds.Add($"EventID={eventId}");
        var lv = level switch { "critical" => "Level=1", "error" => "(Level=1 or Level=2)", "warning" => "(Level=1 or Level=2 or Level=3)", _ => "" };
        if (lv.Length > 0) conds.Add(lv);
        if (source.Length > 0) conds.Add($"Provider[@Name='{source}']");
        var query = new EventLogQuery(log, PathType.LogName, $"*[System[{string.Join(" and ", conds)}]]") { ReverseDirection = true };
        var n = 0;
        string last = "";
        using var reader = new EventLogReader(query);
        for (EventRecord? rec = reader.ReadEvent(); rec is not null && n < 1000; rec = reader.ReadEvent())
        {
            using (rec)
            {
                if (n == 0)
                {
                    string desc;
                    try { desc = rec.FormatDescription() ?? ""; } catch { desc = ""; }
                    last = Short($"{rec.ProviderName} {rec.Id}: {desc}".Replace('\r', ' ').Replace('\n', ' '));
                }
                n++;
            }
        }
        return new ProbeResult { N = n, Last = last };
    }

    private static async Task<ProbeResult> PingAsync(string host)
    {
        if (!HostRe.IsMatch(host)) return new ProbeResult { Error = "Ungültiger Host" };
        using var ping = new Ping();
        var ok = 0; long total = 0;
        for (var i = 0; i < 3; i++)
        {
            try
            {
                var r = await ping.SendPingAsync(host, 2000);
                if (r.Status == IPStatus.Success) { ok++; total += r.RoundtripTime; }
            }
            catch (PingException ex) { return new ProbeResult { Ok = false, Error = Short(ex.InnerException?.Message ?? ex.Message) }; }
        }
        return new ProbeResult { Ok = ok > 0, Ms = ok > 0 ? total / ok : null, N = 3 - ok };
    }

    private static async Task<ProbeResult> PortAsync(string host, int port)
    {
        if (!HostRe.IsMatch(host) || port is < 1 or > 65535) return new ProbeResult { Error = "Ungültiges Ziel" };
        var sw = Stopwatch.StartNew();
        using var tcp = new TcpClient();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        try
        {
            await tcp.ConnectAsync(host, port, cts.Token);
            return new ProbeResult { Ok = true, Ms = sw.ElapsedMilliseconds };
        }
        catch (Exception ex)
        {
            return new ProbeResult { Ok = false, Error = Short(ex is OperationCanceledException ? "Zeitüberschreitung" : ex.Message) };
        }
    }

    private static readonly HttpClient Http = new(new SocketsHttpHandler { AllowAutoRedirect = true, MaxAutomaticRedirections = 5 })
    {
        Timeout = TimeSpan.FromSeconds(15),
    };

    private static async Task<ProbeResult> HttpAsync(string url, string contains)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || (u.Scheme != "http" && u.Scheme != "https")) return new ProbeResult { Error = "Ungültige Adresse" };
        var sw = Stopwatch.StartNew();
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, u);
            req.Headers.UserAgent.ParseAdd("EMHA-Agent-Check");
            using var res = await Http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead);
            var r = new ProbeResult { Status = (int)res.StatusCode, Ms = sw.ElapsedMilliseconds };
            if (contains.Length > 0)
            {
                // Höchstens 1 MB lesen — der Check sucht einen Text, keine Datei.
                using var stream = await res.Content.ReadAsStreamAsync();
                var buf = new byte[1024 * 1024];
                var read = 0; int got;
                while (read < buf.Length && (got = await stream.ReadAsync(buf.AsMemory(read))) > 0) read += got;
                r.Ok = System.Text.Encoding.UTF8.GetString(buf, 0, read).Contains(contains, StringComparison.OrdinalIgnoreCase);
            }
            return r;
        }
        catch (Exception ex)
        {
            return new ProbeResult { Error = Short(ex.InnerException?.Message ?? ex.Message), Ms = sw.ElapsedMilliseconds };
        }
    }

    // Restlaufzeit des Zertifikats in Tagen. Gelesen wird auch ein ungültiges Zertifikat (sonst gäbe
    // es für ein abgelaufenes gar keinen Wert); ob die Kette stimmt, geht als Ok mit.
    private static async Task<ProbeResult> CertAsync(string host, int port)
    {
        if (!HostRe.IsMatch(host) || port is < 1 or > 65535) return new ProbeResult { Error = "Ungültiges Ziel" };
        X509Certificate2? cert = null;
        var chainOk = false;
        try
        {
            using var tcp = new TcpClient();
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            await tcp.ConnectAsync(host, port, cts.Token);
            using var ssl = new SslStream(tcp.GetStream(), false, (_, c, _, errors) =>
            {
                if (c is not null) cert = new X509Certificate2(c);
                chainOk = errors == SslPolicyErrors.None;
                return true;
            });
            await ssl.AuthenticateAsClientAsync(new SslClientAuthenticationOptions { TargetHost = host }, cts.Token);
        }
        catch (Exception ex) when (cert is null)
        {
            return new ProbeResult { Error = Short(ex.InnerException?.Message ?? ex.Message) };
        }
        catch { }
        if (cert is null) return new ProbeResult { Error = "Kein Zertifikat erhalten" };
        using (cert)
        {
            var days = Math.Round((cert.NotAfter.ToUniversalTime() - DateTime.UtcNow).TotalDays, 1);
            return new ProbeResult { DaysLeft = days, Ok = chainOk, Last = Short(cert.GetNameInfo(X509NameType.SimpleName, false)) };
        }
    }

    private static string Short(string s) => s.Length <= 200 ? s : s[..199] + "…";
}

public sealed class ProbeResult
{
    [JsonPropertyName("ok")] public bool? Ok { get; set; }
    [JsonPropertyName("n")] public int? N { get; set; }
    [JsonPropertyName("ms")] public long? Ms { get; set; }
    [JsonPropertyName("status")] public int? Status { get; set; }
    [JsonPropertyName("daysLeft")] public double? DaysLeft { get; set; }
    [JsonPropertyName("last")] public string? Last { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
}
