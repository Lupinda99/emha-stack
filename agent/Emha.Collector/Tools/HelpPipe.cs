using System.IO.Pipes;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace Emha.Collector.Tools;

// "Hilfe anfordern" aus dem Tray (seit 2.6, Masterplan Kap. 99 Self-Service). Das Tray läuft als
// Benutzer und hat kein Credential; es bittet den Dienst über eine Named Pipe, der Dienst meldet es
// dem Server. Wer fragt, nimmt der Dienst NICHT aus der Nachricht, sondern aus der Identität des
// Pipe-Clients (Windows sagt, wer am anderen Ende ist) — ein Benutzer kann sich nicht als anderer
// ausgeben. Höchstens eine Anfrage je 5 Minuten; mehr Knopfdrücke ändern nichts.
[SupportedOSPlatform("windows")]
internal static class HelpPipe
{
    public const string Name = "emha-agent-user";
    private static DateTime _last = DateTime.MinValue;

    public static void Start(string serverUrl, CancellationToken ct) => _ = Task.Run(() => LoopAsync(serverUrl, ct));

    // Immer eine lauschende Instanz vorhalten (Review 2026-09-24): die nächste wird angelegt, BEVOR
    // die aktuelle bearbeitet wird — sonst könnte ein lokaler Benutzer in der Lücke eine gleichnamige
    // Pipe anlegen und dem Tray eigene Antworten unterschieben. Die allererste mit FirstPipeInstance:
    // gibt es den Namen schon (jemand war schneller), scheitert das laut statt still mitzuspielen.
    private static NamedPipeServerStream Create(bool first)
    {
        var security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null), PipeAccessRights.ReadWrite, AccessControlType.Allow));
        var options = PipeOptions.Asynchronous | (first ? PipeOptions.FirstPipeInstance : PipeOptions.None);
        return NamedPipeServerStreamAcl.Create(Name, PipeDirection.InOut, 4, PipeTransmissionMode.Byte, options, 4096, 4096, security);
    }

    private static async Task LoopAsync(string serverUrl, CancellationToken ct)
    {
        NamedPipeServerStream? next = null;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                next ??= Create(first: true);
                await next.WaitForConnectionAsync(ct);
                var current = next;
                next = Create(first: false);
                _ = Task.Run(() => ServeAsync(current, serverUrl, ct));
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { next?.Dispose(); return; }
            catch (Exception ex)
            {
                Config.Log($"Hilfe-Kanal: {ex.Message}");
                next?.Dispose();
                next = null;
                try { await Task.Delay(TimeSpan.FromSeconds(30), ct); } catch { return; }
            }
        }
    }

    private static async Task ServeAsync(NamedPipeServerStream pipe, string serverUrl, CancellationToken ct)
    {
        using (pipe)
        {
            try
            {
                var reply = await HandleAsync(pipe, serverUrl, ct);
                var bytes = Encoding.UTF8.GetBytes(reply + "\n");
                await pipe.WriteAsync(bytes, ct);
                await pipe.FlushAsync(ct);
            }
            catch { /* Client weg, Zeitgrenze — betrifft nur diese eine Verbindung */ }
        }
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNamedPipeClientSessionId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint sessionId);

    private static async Task<string> HandleAsync(NamedPipeServerStream pipe, string serverUrl, CancellationToken ct)
    {
        var buf = new byte[4096];
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromSeconds(10));
        var n = await pipe.ReadAsync(buf, cts.Token);
        string action = "", text = "";
        try
        {
            using var doc = JsonDocument.Parse(Encoding.UTF8.GetString(buf, 0, n));
            action = doc.RootElement.TryGetProperty("action", out var a) ? a.GetString() ?? "" : "";
            text = doc.RootElement.TryGetProperty("text", out var t) ? t.GetString() ?? "" : "";
        }
        catch { return Json(false, "Ungültige Anfrage"); }
        if (action != "help") return Json(false, "Unbekannte Aktion");
        if (!Policy.Bool("userHelpEnabled")) return Json(false, "Hilfeanfragen sind auf diesem Gerät abgeschaltet.");
        if (DateTime.UtcNow - _last < TimeSpan.FromMinutes(5)) return Json(true, "Die Anfrage ist schon unterwegs — wir melden uns.");
        // Wer fragt: die Windows-Sitzung des Clients (vom System gemeldet, nicht vom Client behauptet)
        // und deren angemeldeter Benutzer. GetImpersonationUserName bräuchte Impersonation-Rechte,
        // die der Client bewusst nicht vergibt (nur Identification).
        var user = GetNamedPipeClientSessionId(pipe.SafePipeHandle, out var sid) ? UserSession.SessionUser((int)sid) : "";
        var credential = Config.LoadCredential();
        if (credential.Length == 0) return Json(false, "Das Gerät ist noch nicht eingerichtet.");
        var body = JsonSerializer.Serialize(new Dictionary<string, string>
        {
            ["user"] = user.Length > 100 ? user[..100] : user,
            ["text"] = text.Length > 500 ? text[..500] : text,
        });
        var r = await new ApiClient(serverUrl).PostJsonAsync(credential, "/api/agent/v1/help", body, ct);
        if (!r.Ok) return Json(false, "Die Anfrage ließ sich gerade nicht senden. Bitte später erneut versuchen oder anrufen.");
        _last = DateTime.UtcNow;
        Config.Log($"Hilfe angefordert von {user}");
        return Json(true, "Ihre Anfrage ist eingegangen. Wir melden uns so bald wie möglich.");
    }

    private static string Json(bool ok, string message) =>
        JsonSerializer.Serialize(new Dictionary<string, object> { ["ok"] = ok, ["message"] = message });

    // Für das Tray: Anfrage senden, Antworttext zurück.
    public static string Request(string action, string text = "")
    {
        try
        {
            using var client = new NamedPipeClientStream(".", Name, PipeDirection.InOut, PipeOptions.None, TokenImpersonationLevel.Identification);
            client.Connect(3000);
            var req = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new Dictionary<string, string> { ["action"] = action, ["text"] = text }));
            client.Write(req, 0, req.Length);
            client.Flush();
            var buf = new byte[4096];
            var n = client.Read(buf, 0, buf.Length);
            using var doc = JsonDocument.Parse(Encoding.UTF8.GetString(buf, 0, n));
            return doc.RootElement.TryGetProperty("message", out var m) ? m.GetString() ?? "" : "";
        }
        catch
        {
            return $"Der {Brand.Name}-Dienst antwortet nicht. Bitte telefonisch melden.";
        }
    }
}
