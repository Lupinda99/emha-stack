using System.Net;
using System.Net.Http.Headers;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;

namespace Emha.Collector;

// Die Verbindung zu emha.app. Outbound-only über HTTPS (Masterplan Kap. 8) — der Agent horcht
// auf nichts. Befehle holt er sich selbst ab (PollCommandsAsync); der Server erreicht ihn nie.
[SupportedOSPlatform("windows")]
internal sealed class ApiClient
{
    private readonly HttpClient _http;
    // Eigener Client für Dateiübertragungen: der gemeinsame bricht nach 60 s ab, eine große Datei
    // braucht länger. Heartbeat und Befehle behalten ihre kurze Grenze.
    private static readonly HttpClient Long = new() { Timeout = TimeSpan.FromMinutes(30) };
    private readonly string _baseUrl;

    public ApiClient(string baseUrl)
    {
        _baseUrl = baseUrl.TrimEnd('/');
        _http = new HttpClient { Timeout = TimeSpan.FromSeconds(60) };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"EmhaCollector/{Program.Version}");
    }

    // RetryAfter (seit 2.7): aus dem Kopf Retry-After bei 429/503 — der Postausgang wartet dann
    // genau so lange, statt das Paket zu verwerfen (Core/OutboxPolicy.cs).
    public sealed record Result(bool Ok, HttpStatusCode Status, string Body, TimeSpan? RetryAfter = null);

    private static TimeSpan? RetryAfterOf(HttpResponseMessage response)
    {
        var ra = response.Headers.RetryAfter;
        if (ra is null) return null;
        if (ra.Delta is { } d) return d;
        if (ra.Date is { } at) { var left = at.UtcDateTime - DateTime.UtcNow; return left > TimeSpan.Zero ? left : TimeSpan.Zero; }
        return null;
    }

    private static async Task<Result> ReadAsync(HttpResponseMessage response, CancellationToken ct = default) =>
        new(response.IsSuccessStatusCode, response.StatusCode, await response.Content.ReadAsStringAsync(ct), RetryAfterOf(response));

    private async Task<Result> PostAsync(string path, string json, string bearer)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"{_baseUrl}{path}")
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);

        using var response = await _http.SendAsync(request);
        return await ReadAsync(response);
    }

    // Drei Versuche mit wachsender Pause. Gegen einen kurzen Netzaussetzer oder einen Neustart
    // des Servers hilft das; gegen ein abgelehntes Credential nicht — deshalb wird bei 4xx sofort
    // aufgegeben statt dreimal dasselbe falsche Token zu schicken. Seit 2.7: nennt der Server bei
    // 429/503 eine längere Wartezeit (Retry-After), wird hier nicht dagegen angefragt — der
    // Aufrufer legt das Paket in den Postausgang, der die Zeit abwartet.
    private async Task<Result> PostWithRetryAsync(string path, string json, string bearer)
    {
        Result last = new(false, 0, "");
        for (var attempt = 1; attempt <= 3; attempt++)
        {
            try
            {
                last = await PostAsync(path, json, bearer);
                if (last.Ok) return last;
                var code = (int)last.Status;
                if (code >= 400 && code < 500 && code != 429) return last;
                if (last.RetryAfter is { } ra && ra > TimeSpan.FromSeconds(attempt * 5)) return last;
            }
            catch (Exception ex)
            {
                last = new Result(false, 0, ex.Message);
            }
            if (attempt < 3) await Task.Delay(TimeSpan.FromSeconds(attempt * 5));
        }
        return last;
    }

    // Einmal senden, ohne Wiederholung — für den Postausgang, der selbst entscheidet, wann es
    // weitergeht.
    public async Task<Result> PostOnceAsync(string path, string json, string bearer)
    {
        try { return await PostAsync(path, json, bearer); }
        catch (Exception ex) { return new Result(false, 0, ex.Message); }
    }

    // --- Registrierung ------------------------------------------------------------------------

    // Status wandert mit (AP-1): der Aufrufer muss „Token ist endgültig nichts mehr wert"
    // (401/403) von „gerade kein Netz" unterscheiden können, um zu entscheiden, ob der
    // Klartext-Token aus der Registry verschwinden muss.
    // AgentId (2.8): die Nummer des Agenten beim Server — Maßstab für agent_id in signierten Befehlen.
    public sealed record EnrollResult(bool Ok, string Credential, bool DeviceLinked, string Error, HttpStatusCode Status = 0, TimeSpan? RetryAfter = null)
    {
        public long? AgentId { get; init; }
    }

    public async Task<EnrollResult> EnrollAsync(string enrollmentToken, Model.NetworkInfo network, Model.ServerInfo server)
    {
        var payload = JsonSerializer.Serialize(new
        {
            hostname = server.Hostname,
            machineGuid = server.MachineGuid,
            smbiosUuid = server.SmbiosUuid,
            serialNumber = server.SerialNumber,
            adObjectGuid = server.AdObjectGuid,
            collectorVersion = Program.Version,
            // Kostet im Paket praktisch nichts und macht aus einem gemeldeten Agenten einen
            // brauchbaren Geraeteeintrag, ohne auf den ersten Inventarlauf zu warten.
            os = server.Os,
            deviceType = server.DeviceType,
            ipAddress = server.IpAddresses.Count > 0 ? server.IpAddresses[0] : "",
            macAddress = server.MacAddresses.Count > 0 ? server.MacAddresses[0] : "",
        });
        _ = network;

        var result = await PostWithRetryAsync("/api/agent/v1/enroll", payload, enrollmentToken);
        if (!result.Ok) return new EnrollResult(false, "", false, Describe(result), result.Status, result.RetryAfter);

        try
        {
            using var doc = JsonDocument.Parse(result.Body);
            var credential = doc.RootElement.GetProperty("credential").GetString() ?? "";
            var linked = doc.RootElement.TryGetProperty("deviceLinked", out var l) && l.ValueKind == JsonValueKind.True;
            long? agentId = doc.RootElement.TryGetProperty("agentId", out var a) && a.ValueKind == JsonValueKind.Number && a.TryGetInt64(out var ai) && ai > 0 ? ai : null;
            return credential.Length > 0
                ? new EnrollResult(true, credential, linked, "", result.Status) { AgentId = agentId }
                : new EnrollResult(false, "", false, "Antwort enthielt kein Credential", result.Status);
        }
        catch (Exception ex)
        {
            return new EnrollResult(false, "", false, $"Antwort nicht lesbar: {ex.Message}", result.Status);
        }
    }

    // --- Abmeldung bei der Deinstallation (AP-5) -----------------------------------------------
    //
    // Eigener, kurzer Timeout statt der 60 Sekunden des geteilten HttpClient und ohne Retry: eine
    // Deinstallation darf an einem nicht erreichbaren Server nicht hängen bleiben. Offline
    // deinstallieren muss möglich bleiben — dann bleibt der Agent serverseitig eben 'active' und
    // fällt in den Offline-Check, wie bisher auch.
    public async Task<bool> DeregisterAsync(string credential, TimeSpan timeout)
    {
        try
        {
            using var cts = new CancellationTokenSource(timeout);
            using var request = new HttpRequestMessage(HttpMethod.Post, $"{_baseUrl}/api/agent/v1/deregister")
            {
                Content = new StringContent("{}", Encoding.UTF8, "application/json"),
            };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
            using var response = await _http.SendAsync(request, cts.Token);
            return response.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }

    // --- Daten senden -------------------------------------------------------------------------

    public Task<Result> SendMetricsAsync(string credential, string json) =>
        PostWithRetryAsync("/api/agent/v1/metrics", json, credential);

    // Der Server nimmt Messwerte auch dann an, wenn der Agent noch keinem dokumentierten Geraet
    // zugeordnet ist — speichern kann er sie dann aber nicht. Ein blosser HTTP-200 heisst also
    // nicht, dass die Werte irgendwo angekommen sind. Ohne diese Unterscheidung meldete der
    // Collector "gesendet" und das Symbol stand auf gruen, waehrend in der Oberflaeche nichts
    // auftauchte — die unangenehmste Sorte Fehler, weil sie wie Erfolg aussieht.
    public static bool WasStored(Result r)
    {
        if (!r.Ok) return false;
        try
        {
            using var doc = JsonDocument.Parse(r.Body);
            return !doc.RootElement.TryGetProperty("accepted", out var a) || a.ValueKind != JsonValueKind.False;
        }
        catch
        {
            return true;   // Antwort nicht lesbar: der Code war 2xx, also im Zweifel als Erfolg werten.
        }
    }

    public static string ReasonOf(Result r)
    {
        try
        {
            using var doc = JsonDocument.Parse(r.Body);
            return doc.RootElement.TryGetProperty("reason", out var x) ? x.GetString() ?? "" : "";
        }
        catch
        {
            return "";
        }
    }

    public Task<Result> SendInventoryAsync(string credential, string json) =>
        PostWithRetryAsync("/api/agent/v1/inventory", json, credential);

    // --- Dienstmodus (Kap. 9, 103, 127) --------------------------------------------------------

    // Ohne Retry: der nächste Heartbeat kommt ohnehin in einer Minute.
    public async Task<Result> HeartbeatAsync(string credential, string json)
    {
        try { return await PostAsync("/api/agent/v1/heartbeat", json, credential); }
        catch (Exception ex) { return new Result(false, 0, ex.Message); }
    }

    // waitSeconds > 0: Long-Poll — der Server hält die Anfrage bis dahin offen, falls nichts anliegt.
    public async Task<Result> PollCommandsAsync(string credential, int waitSeconds = 0)
    {
        try
        {
            var query = waitSeconds > 0 ? $"?wait={waitSeconds}" : "";
            using var request = new HttpRequestMessage(HttpMethod.Get, $"{_baseUrl}/api/agent/v1/commands{query}");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
            using var response = await _http.SendAsync(request);
            return new Result(response.IsSuccessStatusCode, response.StatusCode, await response.Content.ReadAsStringAsync());
        }
        catch (Exception ex)
        {
            return new Result(false, 0, ex.Message);
        }
    }

    // Mit Retry: ein Ergebnis darf nicht an einem Netzhänger verloren gehen. Die resultId macht
    // die Wiederholung serverseitig unschädlich. Seit 2.7 landet ein Endergebnis, das auch nach
    // drei Versuchen nicht ankommt, im Postausgang (Spool.SendResultAsync).
    public Task<Result> SendResultAsync(string credential, string commandId, string json) =>
        PostWithRetryAsync(ResultPath(commandId), json, credential);

    public static string ResultPath(string commandId) => $"/api/agent/v1/commands/{Uri.EscapeDataString(commandId)}/result";

    // --- Weitere Kanäle (Dateiübertragung, Live-Terminal) ----------------------------------------
    //
    // Ohne Wiederholung: die Aufrufer wiederholen selbst, wo es Sinn ergibt (ein Dateiblock kennt
    // seinen Versatz, ein Terminal fragt ohnehin gleich wieder).

    public async Task<Result> GetAsync(string credential, string path, TimeSpan? timeout = null, CancellationToken ct = default)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"{_baseUrl}{path}");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            if (timeout is { } t) cts.CancelAfter(t);
            using var response = await _http.SendAsync(request, cts.Token);
            return new Result(response.IsSuccessStatusCode, response.StatusCode, await response.Content.ReadAsStringAsync(cts.Token));
        }
        catch (Exception ex)
        {
            return new Result(false, 0, ex.Message);
        }
    }

    // GET mit If-None-Match (Vertrauensliste, 2.8): 304 = unverändert. Die Antwort wird nur bis
    // 512 KB gelesen — mehr ist keine Vertrauensliste.
    public sealed record EtagResult(bool Ok, HttpStatusCode Status, string Body, string ETag);

    public async Task<EtagResult> GetWithEtagAsync(string credential, string path, string etag, CancellationToken ct = default)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"{_baseUrl}{path}");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
            if (etag.Length > 0) request.Headers.TryAddWithoutValidation("If-None-Match", etag);
            using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            var tag = response.Headers.ETag?.ToString() ?? "";
            if (response.StatusCode == HttpStatusCode.NotModified) return new EtagResult(false, response.StatusCode, "", tag);
            await using var stream = await response.Content.ReadAsStreamAsync(ct);
            var buffer = new byte[512 * 1024 + 1];
            var read = 0;
            int n;
            while (read < buffer.Length && (n = await stream.ReadAsync(buffer.AsMemory(read), ct)) > 0) read += n;
            if (read > 512 * 1024) return new EtagResult(false, response.StatusCode, "Antwort zu groß", "");
            return new EtagResult(response.IsSuccessStatusCode, response.StatusCode, Encoding.UTF8.GetString(buffer, 0, read), tag);
        }
        catch (Exception ex)
        {
            return new EtagResult(false, 0, ex.Message, "");
        }
    }

    public async Task<Result> PostJsonAsync(string credential, string path, string json, CancellationToken ct = default)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, $"{_baseUrl}{path}")
            {
                Content = new StringContent(json, Encoding.UTF8, "application/json"),
            };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
            using var response = await _http.SendAsync(request, ct);
            return new Result(response.IsSuccessStatusCode, response.StatusCode, await response.Content.ReadAsStringAsync(ct));
        }
        catch (Exception ex)
        {
            return new Result(false, 0, ex.Message);
        }
    }

    public async Task<Result> PutBytesAsync(string credential, string path, byte[] data, int count, CancellationToken ct = default)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Put, $"{_baseUrl}{path}")
            {
                Content = new ByteArrayContent(data, 0, count),
            };
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
            using var response = await Long.SendAsync(request, ct);
            return new Result(response.IsSuccessStatusCode, response.StatusCode, await response.Content.ReadAsStringAsync(ct));
        }
        catch (Exception ex)
        {
            return new Result(false, 0, ex.Message);
        }
    }

    // Eine Datei vom Server in eine lokale Datei streamen (nicht in den Speicher).
    public async Task<Result> DownloadToFileAsync(string credential, string path, string target, CancellationToken ct = default)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"{_baseUrl}{path}");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
            using var response = await Long.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!response.IsSuccessStatusCode) return new Result(false, response.StatusCode, await response.Content.ReadAsStringAsync(ct));
            await using (var src = await response.Content.ReadAsStreamAsync(ct))
            await using (var dst = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None))
                await src.CopyToAsync(dst, ct);
            return new Result(true, response.StatusCode, "");
        }
        catch (Exception ex)
        {
            return new Result(false, 0, ex.Message);
        }
    }

    public static string Describe(Result r) =>
        r.Status == 0 ? $"keine Verbindung ({r.Body})" : $"HTTP {(int)r.Status}: {Trim(r.Body)}";

    private static string Trim(string body) => body.Length <= 200 ? body : body[..200] + "…";
}

// Offline-Warteschlange / Postausgang (Masterplan Kap. 15, 105; seit 2.7 Tiefen-Audit A8 P1-8).
//
// Ein Notebook beim Kunden ohne Netz, ein Server während eines Leitungsausfalls: was dann nicht
// gesendet werden kann, wird auf die Platte gelegt und beim nächsten Lauf mitgeschickt. Ohne das
// wäre jede Messung während einer Störung verloren — ausgerechnet die Zeit, über die man
// hinterher am meisten wissen will.
//
// Seit 2.7 zwei Postausgänge mit derselben Logik (Core/Outbox.cs):
//   spool\          Messwerte und Inventar, bis 600 Pakete (gut zwei Tage im Fünf-Minuten-Takt)
//   spool\results\  Endergebnisse von Befehlen, die auch nach drei Versuchen nicht ankamen —
//                   eigener Ordner, damit ein Messwert-Rückstau kein Ergebnis aufhält
// 429/503 mit Retry-After halten an, statt zu verwerfen; die Reihenfolge bleibt.
[SupportedOSPlatform("windows")]
internal static class Spool
{
    private const int MaxFiles = 600;
    private const int MaxResults = 500;

    private static readonly Lazy<Core.Outbox> Data = new(() =>
        new Core.Outbox(Config.SpoolDir, MaxFiles, log: Config.Log));
    private static readonly Lazy<Core.Outbox> Results = new(() =>
        new Core.Outbox(Path.Combine(Config.SpoolDir, "results"), MaxResults, log: Config.Log));

    public static void Add(string kind, string json)
    {
        try
        {
            Config.EnsureDataDir();
            Data.Value.Add(kind, json);
        }
        catch (Exception ex)
        {
            Config.Log($"Warteschlange: konnte nicht ablegen — {ex.Message}");
        }
    }

    // Ergebnis einer Direktzustellung vermerken (gleiche Pause für den nächsten Lauf).
    public static void NoteFailure(ApiClient.Result r) =>
        Data.Value.NoteFailure(new Core.Outbox.SendResult((int)r.Status, r.RetryAfter));

    public static bool Due() => Data.Value.Due();

    public static DateTime? NextAttemptUtc => Data.Value.State.NextAttemptUtc;

    // Liegengebliebenes der Reihe nach senden. Bricht beim ersten vorübergehenden Fehlschlag ab
    // (die Pause steht dann in der Zustandsdatei), statt sich durch hunderte Dateien gegen eine
    // Leitung zu werfen, die gerade nicht da ist.
    public static async Task<Core.Outbox.FlushResult> FlushAsync(ApiClient api, string credential)
    {
        try
        {
            return await Data.Value.FlushAsync(async item =>
            {
                var path = item.Kind == "inventory" ? "/api/agent/v1/inventory" : "/api/agent/v1/metrics";
                var r = await api.PostOnceAsync(path, item.Body, credential);
                return new Core.Outbox.SendResult((int)r.Status, r.RetryAfter);
            });
        }
        catch (Exception ex)
        {
            Config.Log($"Warteschlange: {ex.Message}");
            return new Core.Outbox.FlushResult(0, 0, Count(), null, null);
        }
    }

    // Ein Endergebnis zustellen: erst Wartendes (Reihenfolge), dann dieses. Kommt es nicht an und
    // ist der Fehler vorübergehend, wartet es im Postausgang.
    public static async Task<ApiClient.Result> SendResultAsync(ApiClient api, string credential, string commandId, string json)
    {
        var box = Results.Value;
        if (box.Count() > 0)
        {
            await FlushResultsAsync(api, credential);
            if (box.Count() > 0)
            {
                box.Add("result", json, commandId);
                return new ApiClient.Result(false, 0, "in Postausgang (vorherige Ergebnisse warten noch)");
            }
        }
        var r = await api.SendResultAsync(credential, commandId, json);
        var decision = Core.OutboxPolicy.Classify((int)r.Status);
        if (decision is Core.OutboxDecision.Retry or Core.OutboxDecision.Hold)
        {
            try
            {
                Config.EnsureDataDir();
                box.Add("result", json, commandId);
                box.NoteFailure(new Core.Outbox.SendResult((int)r.Status, r.RetryAfter));
                Config.Log($"Ergebnis {commandId[..Math.Min(8, commandId.Length)]}: {ApiClient.Describe(r)} — im Postausgang");
            }
            catch (Exception ex)
            {
                Config.Log($"Ergebnis konnte nicht im Postausgang abgelegt werden: {ex.Message}");
            }
        }
        return r;
    }

    public static async Task<int> FlushResultsAsync(ApiClient api, string credential)
    {
        try
        {
            var box = Results.Value;
            if (box.Count() == 0) return 0;
            var f = await box.FlushAsync(async item =>
            {
                if (item.Key.Length == 0) return new Core.Outbox.SendResult(400);   // unbrauchbar → verwerfen
                var r = await api.PostOnceAsync(ApiClient.ResultPath(item.Key), item.Body, credential);
                return new Core.Outbox.SendResult((int)r.Status, r.RetryAfter);
            });
            if (f.Sent > 0) Config.Log($"Postausgang: {f.Sent} Ergebnis(se) nachgereicht");
            return f.Sent;
        }
        catch (Exception ex)
        {
            Config.Log($"Postausgang (Ergebnisse): {ex.Message}");
            return 0;
        }
    }

    public static int Count()
    {
        try { return Data.Value.Count(); }
        catch { return 0; }
    }

    public static int ResultCount()
    {
        try { return Results.Value.Count(); }
        catch { return 0; }
    }
}
