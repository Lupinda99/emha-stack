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

    public sealed record Result(bool Ok, HttpStatusCode Status, string Body);

    private async Task<Result> PostAsync(string path, string json, string bearer)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"{_baseUrl}{path}")
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);

        using var response = await _http.SendAsync(request);
        var body = await response.Content.ReadAsStringAsync();
        return new Result(response.IsSuccessStatusCode, response.StatusCode, body);
    }

    // Drei Versuche mit wachsender Pause. Gegen einen kurzen Netzaussetzer oder einen Neustart
    // des Servers hilft das; gegen ein abgelehntes Credential nicht — deshalb wird bei 4xx sofort
    // aufgegeben statt dreimal dasselbe falsche Token zu schicken.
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
            }
            catch (Exception ex)
            {
                last = new Result(false, 0, ex.Message);
            }
            if (attempt < 3) await Task.Delay(TimeSpan.FromSeconds(attempt * 5));
        }
        return last;
    }

    // --- Registrierung ------------------------------------------------------------------------

    // Status wandert mit (AP-1): der Aufrufer muss „Token ist endgültig nichts mehr wert"
    // (401/403) von „gerade kein Netz" unterscheiden können, um zu entscheiden, ob der
    // Klartext-Token aus der Registry verschwinden muss.
    public sealed record EnrollResult(bool Ok, string Credential, bool DeviceLinked, string Error, HttpStatusCode Status = 0);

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
        if (!result.Ok) return new EnrollResult(false, "", false, Describe(result), result.Status);

        try
        {
            using var doc = JsonDocument.Parse(result.Body);
            var credential = doc.RootElement.GetProperty("credential").GetString() ?? "";
            var linked = doc.RootElement.TryGetProperty("deviceLinked", out var l) && l.ValueKind == JsonValueKind.True;
            return credential.Length > 0
                ? new EnrollResult(true, credential, linked, "", result.Status)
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
    // die Wiederholung serverseitig unschädlich.
    public Task<Result> SendResultAsync(string credential, string commandId, string json) =>
        PostWithRetryAsync($"/api/agent/v1/commands/{Uri.EscapeDataString(commandId)}/result", json, credential);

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

// Offline-Warteschlange (Masterplan Kap. 15, 105).
//
// Ein Notebook beim Kunden ohne Netz, ein Server während eines Leitungsausfalls: was dann nicht
// gesendet werden kann, wird auf die Platte gelegt und beim nächsten Lauf mitgeschickt. Ohne das
// wäre jede Messung während einer Störung verloren — ausgerechnet die Zeit, über die man
// hinterher am meisten wissen will.
//
// Bewusst als schlichte Dateien statt SQLite: die Warteschlange hält Minuten bis Stunden, nicht
// Wochen, und eine Datenbankdatei mitzuliefern wäre für ein paar JSON-Häppchen unangemessen.
[SupportedOSPlatform("windows")]
internal static class Spool
{
    // Genug für gut zwei Tage im Fünf-Minuten-Takt. Läuft die Störung länger, sind die ältesten
    // Messwerte ohnehin die uninteressantesten — sie fallen zuerst weg, Ergebnisse von Befehlen
    // gäbe es hier ohnehin keine (Kap. 105: bei voller Queue zuerst Bulk-Monitoring verwerfen).
    private const int MaxFiles = 600;

    public static void Add(string kind, string json)
    {
        try
        {
            Config.EnsureDataDir();
            var name = $"{DateTime.UtcNow:yyyyMMdd-HHmmssfff}-{kind}.json";
            File.WriteAllText(Path.Combine(Config.SpoolDir, name), json, new UTF8Encoding(false));
            Trim();
        }
        catch (Exception ex)
        {
            Config.Log($"Warteschlange: konnte nicht ablegen — {ex.Message}");
        }
    }

    private static void Trim()
    {
        var files = new DirectoryInfo(Config.SpoolDir).GetFiles("*.json").OrderBy(f => f.Name).ToList();
        foreach (var file in files.Take(Math.Max(0, files.Count - MaxFiles)))
        {
            try { file.Delete(); } catch { }
        }
    }

    // Beim nächsten erfolgreichen Lauf abarbeiten. Bricht beim ersten Fehlschlag ab, statt sich
    // durch hunderte Dateien gegen eine Leitung zu werfen, die gerade nicht da ist.
    public static async Task<int> FlushAsync(ApiClient api, string credential)
    {
        var sent = 0;
        try
        {
            var files = new DirectoryInfo(Config.SpoolDir).GetFiles("*.json").OrderBy(f => f.Name).ToList();
            foreach (var file in files)
            {
                var json = File.ReadAllText(file.FullName);
                var isInventory = file.Name.Contains("-inventory", StringComparison.OrdinalIgnoreCase);
                var result = isInventory
                    ? await api.SendInventoryAsync(credential, json)
                    : await api.SendMetricsAsync(credential, json);

                if (!result.Ok)
                {
                    // 4xx heißt: dieses Paket wird auch beim nächsten Mal nicht angenommen.
                    // Wegwerfen, sonst verstopft es die Warteschlange für immer.
                    if ((int)result.Status >= 400 && (int)result.Status < 500)
                    {
                        Config.Log($"Warteschlange: {file.Name} endgültig abgelehnt ({(int)result.Status}), verworfen");
                        try { file.Delete(); } catch { }
                        continue;
                    }
                    break;
                }

                try { file.Delete(); } catch { }
                sent++;
            }
        }
        catch (Exception ex)
        {
            Config.Log($"Warteschlange: {ex.Message}");
        }
        return sent;
    }

    public static int Count()
    {
        try { return Directory.Exists(Config.SpoolDir) ? Directory.GetFiles(Config.SpoolDir, "*.json").Length : 0; }
        catch { return 0; }
    }
}
