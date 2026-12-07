using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using Emha.Collector.Core;
using Microsoft.Win32;

namespace Emha.Collector;

// Signierte Befehle auf dem Gerät (Agent 2.8, Signaturformat v1). Die Prüfung selbst ist
// plattformneutral (Core/CommandSignature.cs, Core/TrustList.cs); hier hängt sie an Registry,
// Datenordner und Server.
[SupportedOSPlatform("windows")]
internal static class Signing
{
    private static readonly Lazy<TrustListStore> StoreLazy = new(() =>
    {
        var s = new TrustListStore(Config.DataDir, UpdateKeys.PublicKeyPem);
        Config.Log(s.Load());
        return s;
    });

    public static TrustListStore Store => StoreLazy.Value;

    private static string _lastProblem = "";

    // GET /api/agent/v1/trustlist mit ETag. Jede Antwort, die keine gültige, nicht ältere Liste ist,
    // lässt die bisherige stehen (TrustListStore.Offer). Ins Protokoll nur Änderungen — nicht jede
    // Stunde dieselbe Zeile. Rückgabe: wann der nächste Abruf fällig ist — nach einer Antwort in
    // einer Stunde, ohne Liste beim Server (404) in 15 Minuten, nach Netz- oder Serverfehlern in
    // fünf (ein frisch installierter Agent in enforce soll nicht eine Stunde ohne Liste dastehen).
    // nowUtc: Uhr für die Zukunftsprüfung der Liste (AgentLoop: Serverzeit, höchstens ±24 h verschoben).
    public static async Task<TimeSpan> RefreshAsync(ApiClient api, string credential, DateTime nowUtc)
    {
        var store = Store;
        var r = await api.GetWithEtagAsync(credential, "/api/agent/v1/trustlist", store.Etag);
        string problem;
        TimeSpan next;
        if ((int)r.Status == 304)
        {
            problem = "";
            next = TimeSpan.FromHours(1);
        }
        else if (r.Ok)
        {
            var (outcome, message) = store.Offer(r.Body, r.ETag, nowUtc);
            if (outcome != TrustListStore.Outcome.Unchanged && message.Length > 0) Config.Log(message);
            problem = outcome == TrustListStore.Outcome.Rejected ? message : "";
            next = TimeSpan.FromHours(1);
        }
        else if ((int)r.Status == 404)
        {
            problem = "Server liefert keine Vertrauensliste (404: noch keine hochgeladen oder Server älter als die Signaturprüfung)";
            next = TimeSpan.FromMinutes(15);
        }
        else
        {
            problem = $"Vertrauensliste nicht abrufbar: {ApiClient.Describe(new ApiClient.Result(false, r.Status, r.Body))}";
            next = TimeSpan.FromMinutes(5);
        }
        if (problem.Length > 0 && problem != _lastProblem) Config.Log(problem + (store.Current is null ? " — signaturpflichtige Befehle gelten in enforce als ungültig." : " — die gespeicherte Liste gilt weiter."));
        _lastProblem = problem;
        return next;
    }

    // --- Wiederholungsschutz (Core/SignedReplayGuard.cs) ------------------------------------------

    private static string ReplayFile => Path.Combine(Config.DataDir, "signed-replay.txt");
    private static readonly object ReplayGate = new();
    private static readonly Lazy<SignedReplayGuard> Replay = new(() =>
    {
        try { return SignedReplayGuard.Parse(File.Exists(ReplayFile) ? File.ReadAllText(ReplayFile) : ""); }
        catch { return new SignedReplayGuard(); }
    });

    public static bool AlreadyExecuted(string commandId) => Replay.Value.Seen(commandId, DateTime.UtcNow);

    public static void Executed(string commandId, DateTime expiresAtUtc)
    {
        Replay.Value.Remember(commandId, expiresAtUtc, DateTime.UtcNow);
        lock (ReplayGate)
        {
            try
            {
                Config.EnsureDataDir();
                var tmp = ReplayFile + ".tmp";
                File.WriteAllText(tmp, Replay.Value.Serialize(), new UTF8Encoding(false));
                File.Move(tmp, ReplayFile, overwrite: true);
            }
            catch (Exception ex)
            {
                Config.Log($"signed-replay.txt nicht geschrieben: {ex.Message}");
            }
        }
    }

    // Für --status (eigener Prozess): die gespeicherte Liste prüfen, ohne ins Protokoll zu schreiben.
    public static string Describe()
    {
        var policy = SignaturePolicy.ParseMode(Policy.Text("signedCommands"));
        var store = new TrustListStore(Config.DataDir, UpdateKeys.PublicKeyPem);
        store.Load();
        var list = store.Current;
        // Review M3: wirksamer Modus mit Quelle — die Vertrauensliste kann die Richtlinie nur anheben.
        var choice = SignaturePolicy.EffectiveMode(policy, list);
        return $"{choice.Text}{(choice.FromTrustList ? $" (Richtlinie: {SignaturePolicy.Name(policy)})" : "")}, Vertrauensliste " +
               (list is null ? "fehlt" : $"{list.ActiveCount} aktive Schlüssel, Mindestmodus {list.MinMode} (Stand {list.GeneratedAtUtc:yyyy-MM-dd HH:mm} UTC)");
    }
}

// Wer dieser Agent ist: agentId (Registrierung, Heartbeat), customerId (Heartbeat), MachineGuid
// (Registry). Die beiden Nummern liegen in identity.json im Datenordner (nur SYSTEM und
// Administratoren), damit ein Neustart ohne Netz signierte Befehle nicht als "unbekannt" ablehnt.
[SupportedOSPlatform("windows")]
internal static class AgentIdentityStore
{
    private static string FilePath => Path.Combine(Config.DataDir, "identity.json");
    private static readonly object Gate = new();
    private static bool _loaded;
    private static long? _agentId, _customerId;
    private static string _machineGuid = "", _productType = "";

    public static AgentIdentity Current()
    {
        lock (Gate)
        {
            Load();
            return new AgentIdentity(MachineGuid(), _agentId, _customerId);
        }
    }

    // Aus der Registrierung: neue Identität, die Kundennummer kommt mit dem nächsten Heartbeat.
    public static void Enrolled(long? agentId)
    {
        lock (Gate)
        {
            Load();
            _agentId = agentId;
            _customerId = null;
            Save();
        }
    }

    // Aus dem Heartbeat (Felder agentId/customerId; ein Server vor H2 schickt sie nicht).
    public static void Observe(long? agentId, long? customerId)
    {
        lock (Gate)
        {
            Load();
            var changed = false;
            if (agentId is > 0 && agentId != _agentId) { _agentId = agentId; changed = true; }
            if (customerId is > 0 && customerId != _customerId) { _customerId = customerId; changed = true; }
            if (changed) Save();
        }
    }

    // ProductType selbst (WinNT, ServerNT, LanmanNT; "" = unlesbar) — LocalUserTools lehnt auf
    // Domänencontrollern ab (Review Agent-Paket B Nr. 1).
    public static string ProductType
    {
        get
        {
            lock (Gate)
            {
                if (_productType.Length == 0) _productType = ReadHklm(@"SYSTEM\CurrentControlSet\Control\ProductOptions", "ProductType");
                return _productType;
            }
        }
    }

    // ProductType: WinNT (Arbeitsplatz), ServerNT, LanmanNT (Domänencontroller). Für REBOOT, das
    // nur auf Servern signaturpflichtig ist — bewusst die eigene Einordnung, nicht die des Servers.
    public static bool ServerClass
    {
        get
        {
            lock (Gate)
            {
                if (_productType.Length == 0) _productType = ReadHklm(@"SYSTEM\CurrentControlSet\Control\ProductOptions", "ProductType");
                return SignaturePolicy.IsServerClass(_productType);
            }
        }
    }

    private static string MachineGuid()
    {
        if (_machineGuid.Length == 0) _machineGuid = ReadHklm(@"SOFTWARE\Microsoft\Cryptography", "MachineGuid");
        return _machineGuid;
    }

    private static string ReadHklm(string path, string name)
    {
        try
        {
            using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
            using var key = hklm.OpenSubKey(path);
            return key?.GetValue(name)?.ToString()?.Trim() ?? "";
        }
        catch
        {
            return "";
        }
    }

    private static void Load()
    {
        if (_loaded) return;
        _loaded = true;
        try
        {
            if (!File.Exists(FilePath)) return;
            using var doc = JsonDocument.Parse(File.ReadAllText(FilePath));
            var root = doc.RootElement;
            if (root.TryGetProperty("agentId", out var a) && a.TryGetInt64(out var ai) && ai > 0) _agentId = ai;
            if (root.TryGetProperty("customerId", out var c) && c.TryGetInt64(out var ci) && ci > 0) _customerId = ci;
        }
        catch (Exception ex)
        {
            Config.Log($"identity.json nicht lesbar — Agent-ID kommt mit dem nächsten Heartbeat: {ex.Message}");
        }
    }

    private static void Save()
    {
        try
        {
            Config.EnsureDataDir();
            using var ms = new MemoryStream();
            using (var w = new Utf8JsonWriter(ms))
            {
                w.WriteStartObject();
                if (_agentId is { } a) w.WriteNumber("agentId", a); else w.WriteNull("agentId");
                if (_customerId is { } c) w.WriteNumber("customerId", c); else w.WriteNull("customerId");
                w.WriteEndObject();
            }
            var tmp = FilePath + ".tmp";
            File.WriteAllText(tmp, Encoding.UTF8.GetString(ms.ToArray()), new UTF8Encoding(false));
            File.Move(tmp, FilePath, overwrite: true);
        }
        catch (Exception ex)
        {
            Config.Log($"identity.json nicht geschrieben: {ex.Message}");
        }
    }
}
