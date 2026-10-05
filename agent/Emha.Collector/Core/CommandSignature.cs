using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Emha.Collector.Core;

// Prüfung signierter Befehle auf dem Gerät (Agent 2.8, Signaturformat v1 §2–§4).
//
// Ein Techniker signiert in doku per WebAuthn (ES256, Windows Hello oder Sicherheitsschlüssel) eine
// kanonische Nutzlast, die den Befehl genau beschreibt. Der Agent rechnet vor dem Ausführen alles
// selbst nach — aus dem, was er TATSÄCHLICH bekommen hat, nicht aus dem, was der Server behauptet:
//
//   1. kid steht in der Vertrauensliste und ist nicht widerrufen               sonst unknown_key
//   2. clientDataJSON: type webauthn.get, challenge = base64url(SHA-256(payload)),
//      origin https://<rp_id oder Unterdomain>, nicht crossOrigin             sonst invalid
//   3. authenticatorData: rpIdHash = SHA-256(rp_id), Flags UP und UV            sonst invalid
//   4. ECDSA-P-256 über authenticatorData ‖ SHA-256(clientDataJSON)            sonst invalid
//   5. Nutzlast kanonisch, v1, alle Felder; kind/command_id/agent_id/
//      machine_guid/customer_id/type und die drei Hashes passen zum Befehl      sonst mismatch
//      not_before ≤ jetzt ≤ expires_at (± 5 min, Serverzeit)                   sonst expired
//   6. RUN_SCRIPT: die Skriptsignatur (kind script) genügt; sha256 = Skripttext,
//      script_id/version = Zustellung. Liegt eine Befehlssignatur dazu, zählen beide.
//
// Jede Abweichung, jedes fehlende oder unlesbare Feld ergibt eine Klasse ungleich ok. Es gibt
// keinen Weg, auf dem „nicht prüfbar" als ok durchgeht.
internal static class SignatureClass
{
    public const string Ok = "ok";
    public const string Missing = "missing";
    public const string Invalid = "invalid";
    public const string UnknownKey = "unknown_key";
    public const string Expired = "expired";
    public const string Mismatch = "mismatch";
    public const string NoTrustList = "no_trustlist";

    public static readonly string[] All = { Ok, Missing, Invalid, UnknownKey, Expired, Mismatch, NoTrustList };

    // Für Meldungen an Menschen.
    public static string Describe(string cls) => cls switch
    {
        Ok => "gültig",
        Missing => "fehlt",
        Invalid => "ungültig",
        UnknownKey => "unbekannter oder widerrufener Schlüssel",
        Expired => "außerhalb des Gültigkeitszeitraums",
        Mismatch => "passt nicht zum Befehl",
        NoTrustList => "keine gültige Vertrauensliste",
        _ => cls,
    };
}

// Ergebnis einer Prüfung. Reason nennt den ersten Grund in Worten — ohne Parameterwerte,
// Geheimnisse oder Skripttext (geht ins Protokoll und an den Server). ExpiresAtUtc: Ende der
// geprüften Befehlssignatur (für den Wiederholungsschutz); null bei reiner Skriptsignatur.
internal sealed record SignatureCheck(string Class, string Reason, string Kid = "", DateTime? ExpiresAtUtc = null)
{
    public bool Ok => Class == SignatureClass.Ok;

    public string Text => Ok
        ? $"Signatur gültig{(Kid.Length > 0 ? $" (Schlüssel {TrustKey.Short(Kid)})" : "")}"
        : $"Signatur: {Class} — {Reason}";
}

// Wer dieser Agent ist — der Maßstab für agent_id, customer_id und machine_guid in der Nutzlast.
// AgentId/CustomerId kommen vom Server (Registrierung, Heartbeat), MachineGuid aus der Registry.
internal sealed record AgentIdentity(string MachineGuid, long? AgentId, long? CustomerId);

internal static class CommandSignature
{
    public static readonly TimeSpan ClockTolerance = TimeSpan.FromMinutes(5);
    // Länger gültige Signaturen werden abgelehnt: die Befehlshistorie des Agenten (letzte 1000 IDs)
    // schützt vor dem erneuten Einspielen eines schon ausgeführten Befehls nur, solange sie ihn noch
    // kennt. Ad-hoc-Befehle gelten Minuten, geplante Neustarts höchstens Tage.
    public static readonly TimeSpan MaxWindow = TimeSpan.FromDays(7);

    private static readonly string[] CommandKeys =
    {
        "agent_id", "command_id", "customer_id", "expires_at", "kind", "machine_guid", "nonce",
        "not_before", "params_sha256", "script_sha256", "secrets_sha256", "type", "v",
    };
    private static readonly string[] ScriptKeys = { "kind", "name", "script_id", "sha256", "v", "version" };

    // command: der zugestellte Befehl ({id, type, params, secrets?, script?, signature?, script_signature?}).
    // now: Serverzeit, für Signaturen begrenzt (ClockSync.BoundedServerNow).
    // originHost: Host des Servers, mit dem der Agent spricht. Gesetzt muss die Signatur genau dort
    // entstanden sein (strenger als Format §4.2, das jede Unterdomain der rp_id zulässt — dort liegen
    // auch Kundenwebseiten und die anderen Apps); null = nur die Regel aus dem Format.
    public static SignatureCheck Verify(JsonElement command, AgentIdentity identity, TrustList? trust, DateTime nowUtc, string? originHost = null)
    {
        if (command.ValueKind != JsonValueKind.Object) return new(SignatureClass.Invalid, "Befehl ist kein Objekt");
        var type = Str(command, "type");
        var hasCommandSig = TryGetSignature(command, "signature", out var commandSig);

        if (type == "RUN_SCRIPT")
        {
            var hasScriptSig = TryGetScriptSignature(command, out var scriptSig);
            if (!hasScriptSig) return new(SignatureClass.Missing, "Skriptsignatur fehlt");
            var s = VerifyOne(scriptSig, "script", command, identity, trust, nowUtc, originHost);
            if (!s.Ok || !hasCommandSig) return s;
            // Mit zusätzlicher Befehlssignatur zählt auch sie — und ihr Ablauf (Wiederholungsschutz).
            return VerifyOne(commandSig, "command", command, identity, trust, nowUtc, originHost);
        }

        if (!hasCommandSig) return new(SignatureClass.Missing, "Befehlssignatur fehlt");
        return VerifyOne(commandSig, "command", command, identity, trust, nowUtc, originHost);
    }

    // Signaturobjekt am Befehl. Erwartet als Objekt; als JSON-Zeichenkette verpackt wird es
    // ausgepackt (nur die Verpackung — geprüft wird gleich streng).
    private static bool TryGetSignature(JsonElement owner, string name, out JsonElement sig)
    {
        sig = default;
        if (owner.ValueKind != JsonValueKind.Object || !owner.TryGetProperty(name, out var el)) return false;
        if (el.ValueKind == JsonValueKind.Null) return false;
        if (el.ValueKind == JsonValueKind.String)
        {
            var text = el.GetString() ?? "";
            if (text.Length == 0) return false;
            try
            {
                using var doc = JsonDocument.Parse(text);
                sig = doc.RootElement.Clone();
            }
            catch (JsonException)
            {
                sig = el;   // bleibt eine Zeichenkette → invalid
            }
            return true;
        }
        sig = el;
        return true;
    }

    // Skriptsignatur: script_signature am Befehl (so liefert withScript() sie laut Spec H2) oder
    // signature im script-Objekt. Gibt es beide, gilt script_signature.
    private static bool TryGetScriptSignature(JsonElement command, out JsonElement sig)
    {
        if (TryGetSignature(command, "script_signature", out sig)) return true;
        return command.TryGetProperty("script", out var script) && TryGetSignature(script, "signature", out sig);
    }

    private static SignatureCheck VerifyOne(JsonElement sig, string kind, JsonElement command, AgentIdentity identity, TrustList? trust, DateTime nowUtc, string? originHost)
    {
        // --- Form des Signaturobjekts (§3) ---
        if (sig.ValueKind != JsonValueKind.Object) return new(SignatureClass.Invalid, "Signaturobjekt ist kein JSON-Objekt");
        if (!sig.TryGetProperty("v", out var v) || v.ValueKind != JsonValueKind.Number || !v.TryGetInt32(out var sv) || sv != 1)
            return new(SignatureClass.Invalid, "Signaturobjekt: Version ist nicht 1");
        var kidRaw = Str(sig, "kid");
        var payload = Str(sig, "payload");
        var clientData = B64.Decode(Str(sig, "client_data"), 4096);
        var authData = B64.Decode(Str(sig, "authenticator_data"), 1024);
        var der = B64.Decode(Str(sig, "signature"), 256);
        var kid = B64.NormalizeId(kidRaw);
        if (kid.Length == 0) return new(SignatureClass.Invalid, "kid fehlt oder ist kein base64url");
        if (payload.Length is 0 or > 8192) return new(SignatureClass.Invalid, "Nutzlast fehlt oder ist zu lang", kid);
        if (clientData is null || authData is null || der is null) return new(SignatureClass.Invalid, "client_data, authenticator_data oder signature fehlt bzw. ist kein base64url", kid);

        // --- 1. Schlüssel ---
        if (trust is null) return new(SignatureClass.NoTrustList, "keine gültige Vertrauensliste auf dem Gerät", kid);
        var key = trust.Find(kid);
        if (key is null) return new(SignatureClass.UnknownKey, "Schlüssel steht nicht in der Vertrauensliste", kid);
        if (!key.Active) return new(SignatureClass.UnknownKey, "Schlüssel ist widerrufen", kid);

        // --- 2. clientDataJSON ---
        var challenge = SHA256.HashData(Encoding.UTF8.GetBytes(payload));
        var cd = CheckClientData(clientData, challenge, trust.RpId, originHost);
        if (cd.Length > 0) return new(SignatureClass.Invalid, cd, kid);

        // --- 3. authenticatorData ---
        if (authData.Length < 37) return new(SignatureClass.Invalid, "authenticatorData zu kurz", kid);
        var rpHash = SHA256.HashData(Encoding.UTF8.GetBytes(trust.RpId));
        if (!authData.AsSpan(0, 32).SequenceEqual(rpHash)) return new(SignatureClass.Invalid, "rpId-Hash passt nicht zur Domain der Vertrauensliste", kid);
        var flags = authData[32];
        if ((flags & 0x01) == 0) return new(SignatureClass.Invalid, "Benutzeranwesenheit (UP) nicht bestätigt", kid);
        if ((flags & 0x04) == 0) return new(SignatureClass.Invalid, "Benutzerprüfung (UV) fehlt", kid);

        // --- 4. ES256 ---
        if (!VerifyEs256(key.Spki, authData, clientData, der)) return new(SignatureClass.Invalid, "Signatur passt nicht zum Schlüssel", kid);

        // --- 5./6. Nutzlast gegen den Befehl ---
        JsonDocument doc;
        try
        {
            if (!CanonicalJson.IsCanonical(payload)) return new(SignatureClass.Invalid, "Nutzlast ist nicht kanonisch", kid);
            doc = JsonDocument.Parse(payload);
        }
        catch (JsonException)
        {
            return new(SignatureClass.Invalid, "Nutzlast ist kein JSON", kid);
        }
        using (doc)
        {
            var p = doc.RootElement;
            if (p.ValueKind != JsonValueKind.Object) return new(SignatureClass.Invalid, "Nutzlast ist kein Objekt", kid);
            if (!p.TryGetProperty("v", out var pv) || pv.ValueKind != JsonValueKind.Number || !pv.TryGetInt32(out var pvi) || pvi != 1)
                return new(SignatureClass.Invalid, "Nutzlast: Version ist nicht 1", kid);
            var payloadKind = Str(p, "kind");
            if (payloadKind != kind)
                return new(SignatureClass.Mismatch, kind == "script" ? "Skriptsignatur trägt keine Skript-Nutzlast" : "Befehlssignatur trägt keine Befehls-Nutzlast", kid);
            var expected = kind == "script" ? ScriptKeys : CommandKeys;
            var names = p.EnumerateObject().Select(x => x.Name).ToList();
            if (names.Count != expected.Length || !expected.All(names.Contains))
                return new(SignatureClass.Invalid, "Nutzlast hat nicht genau die Felder aus Format v1", kid);

            var why = kind == "script" ? MatchScript(p, command) : MatchCommand(p, command, identity);
            if (why.Length > 0) return new(SignatureClass.Mismatch, why, kid);

            if (kind == "command")
            {
                if (!TrustList.TryTime(Str(p, "not_before"), out var notBefore) || !TrustList.TryTime(Str(p, "expires_at"), out var expiresAt))
                    return new(SignatureClass.Invalid, "not_before oder expires_at ist kein Zeitpunkt", kid);
                if (expiresAt < notBefore || expiresAt - notBefore > MaxWindow)
                    return new(SignatureClass.Invalid, "Gültigkeitszeitraum ungültig oder länger als 7 Tage", kid);
                if (nowUtc < notBefore - ClockTolerance) return new(SignatureClass.Expired, "Signatur ist noch nicht gültig (not_before)", kid);
                if (nowUtc > expiresAt + ClockTolerance) return new(SignatureClass.Expired, "Signatur ist abgelaufen (expires_at)", kid);
                return new(SignatureClass.Ok, "", kid, expiresAt);
            }
        }
        return new(SignatureClass.Ok, "", kid);
    }

    // "" = in Ordnung, sonst der Grund.
    internal static string CheckClientData(byte[] clientDataJson, byte[] expectedChallenge, string rpId, string? originHost = null)
    {
        try
        {
            using var doc = JsonDocument.Parse(clientDataJson);
            var c = doc.RootElement;
            if (c.ValueKind != JsonValueKind.Object) return "clientDataJSON ist kein Objekt";
            if (Str(c, "type") != "webauthn.get") return "clientDataJSON: type ist nicht webauthn.get";
            var challenge = B64.Decode(Str(c, "challenge"), 64);
            if (challenge is null || !challenge.AsSpan().SequenceEqual(expectedChallenge)) return "Challenge passt nicht zur Nutzlast";
            var origin = Str(c, "origin");
            if (!OriginMatches(origin, rpId)) return "Origin gehört nicht zur Domain der Vertrauensliste";
            if (originHost is not null && !string.Equals(origin, "https://" + originHost, StringComparison.OrdinalIgnoreCase))
                return "Signatur stammt nicht vom Server dieses Agenten (Origin)";
            if (c.TryGetProperty("crossOrigin", out var co) && co.ValueKind == JsonValueKind.True) return "Signatur stammt aus einem fremden Rahmen (crossOrigin)";
            return "";
        }
        catch (JsonException)
        {
            return "clientDataJSON ist kein JSON";
        }
        catch (InvalidOperationException)
        {
            // Review Welle H N3: ungültiges UTF-8 in einer Zeichenkette fällt erst bei GetString() auf.
            // Bisher fing erst CheckSignature die Ausnahme (Ergebnis ebenfalls invalid) — jetzt mit Grund.
            return "clientDataJSON enthält ungültiges UTF-8";
        }
    }

    // https://<host> ohne Port, Pfad oder Benutzerangabe; host == rp_id oder endet auf .rp_id.
    internal static bool OriginMatches(string origin, string rpId)
    {
        const string prefix = "https://";
        if (!origin.StartsWith(prefix, StringComparison.Ordinal)) return false;
        var host = origin[prefix.Length..];
        if (!TrustList.IsHostName(host)) return false;
        var h = host.ToLowerInvariant();
        var rp = rpId.ToLowerInvariant();
        return h == rp || h.EndsWith("." + rp, StringComparison.Ordinal);
    }

    private static bool VerifyEs256(byte[] spki, byte[] authData, byte[] clientData, byte[] der)
    {
        try
        {
            using var ecdsa = ECDsa.Create();
            ecdsa.ImportSubjectPublicKeyInfo(spki, out _);
            var signed = new byte[authData.Length + 32];
            authData.CopyTo(signed, 0);
            SHA256.HashData(clientData).CopyTo(signed, authData.Length);
            return ecdsa.VerifyData(signed, der, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
        }
        catch (CryptographicException)
        {
            return false;
        }
    }

    private static string MatchCommand(JsonElement p, JsonElement command, AgentIdentity identity)
    {
        var id = Str(command, "id");
        if (id.Length == 0 || !SameId(p, "command_id", id)) return "command_id passt nicht";
        if (Str(p, "type") != Str(command, "type") || Str(command, "type").Length == 0) return "type passt nicht";
        if (identity.AgentId is not { } agentId) return "agent_id dieses Agenten unbekannt (noch kein Heartbeat mit agentId)";
        if (!SameNumber(p, "agent_id", agentId)) return "agent_id passt nicht";
        if (identity.CustomerId is not { } customerId) return "customer_id dieses Agenten unbekannt (noch kein Heartbeat mit customerId)";
        if (!SameNumber(p, "customer_id", customerId)) return "customer_id passt nicht";
        var guid = NormalizeGuid(identity.MachineGuid);
        if (guid.Length == 0) return "MachineGuid dieses Geräts nicht lesbar";
        if (NormalizeGuid(Str(p, "machine_guid")) != guid) return "machine_guid gehört zu einem anderen Gerät";
        if (Str(p, "nonce").Length == 0) return "nonce fehlt";

        string paramsHash, secretsHash, scriptHash;
        try
        {
            paramsHash = command.TryGetProperty("params", out var pars) && pars.ValueKind != JsonValueKind.Null
                ? CanonicalJson.Sha256Hex(pars) : CanonicalJson.Sha256Hex("{}");
            secretsHash = command.TryGetProperty("secrets", out var sec) && sec.ValueKind != JsonValueKind.Null
                ? CanonicalJson.Sha256Hex(sec) : "";
            scriptHash = ScriptBody(command) is { } body ? CanonicalJson.Sha256Hex(body) : "";
        }
        catch (FormatException)
        {
            return "params oder Geheimnisse nicht kanonisierbar";
        }
        if (!HexEquals(Str(p, "params_sha256"), paramsHash)) return "params_sha256 passt nicht zu den gelieferten Parametern";
        if (!NullableHexEquals(p, "script_sha256", scriptHash)) return "script_sha256 passt nicht zum gelieferten Skripttext";
        if (!NullableHexEquals(p, "secrets_sha256", secretsHash)) return "secrets_sha256 passt nicht zu den gelieferten Geheimnissen";
        return "";
    }

    private static string MatchScript(JsonElement p, JsonElement command)
    {
        if (ScriptBody(command) is not { } body) return "Skripttext fehlt in der Zustellung";
        if (!HexEquals(Str(p, "sha256"), CanonicalJson.Sha256Hex(body))) return "sha256 passt nicht zum gelieferten Skripttext";
        if (!command.TryGetProperty("script", out var script)) return "Skript fehlt in der Zustellung";
        var scriptId = Num(script, "scriptId") ?? Num(script, "script_id");
        var version = Num(script, "version");
        if (scriptId is null || version is null) return "Skript-ID oder Version fehlen in der Zustellung";
        if (!SameNumber(p, "script_id", scriptId.Value)) return "script_id passt nicht";
        if (!SameNumber(p, "version", version.Value)) return "Skriptversion passt nicht";
        if (Str(p, "name").Length == 0) return "Skriptname fehlt";
        return "";
    }

    private static string? ScriptBody(JsonElement command) =>
        command.TryGetProperty("script", out var s) && s.ValueKind == JsonValueKind.Object &&
        s.TryGetProperty("body", out var b) && b.ValueKind == JsonValueKind.String ? b.GetString() : null;

    // command_id ist bei doku eine UUID (rmm_commands.id), Format §2 schreibt <int>: beides geht —
    // als Zeichenkette (UUID ohne Rücksicht auf Groß/Klein) oder als Zahl.
    private static bool SameId(JsonElement p, string name, string id)
    {
        if (!p.TryGetProperty(name, out var v)) return false;
        return v.ValueKind switch
        {
            JsonValueKind.String => string.Equals(v.GetString(), id, StringComparison.OrdinalIgnoreCase),
            JsonValueKind.Number => string.Equals(v.GetRawText(), id, StringComparison.Ordinal),
            _ => false,
        };
    }

    private static bool SameNumber(JsonElement p, string name, long expected) =>
        p.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n) && n == expected;

    private static long? Num(JsonElement o, string name) =>
        o.ValueKind == JsonValueKind.Object && o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n) ? n : null;

    // Hex-Vergleich ohne Rücksicht auf Groß/Klein; leere Werte sind nie gleich.
    private static bool HexEquals(string a, string b) =>
        a.Length == 64 && b.Length == 64 && string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    // Feld null ↔ nichts geliefert; Feld Hex ↔ Hash des Gelieferten. Fehlt das Feld ganz: Abweichung.
    private static bool NullableHexEquals(JsonElement p, string name, string actual)
    {
        if (!p.TryGetProperty(name, out var v)) return false;
        if (v.ValueKind == JsonValueKind.Null) return actual.Length == 0;
        return v.ValueKind == JsonValueKind.String && HexEquals(v.GetString() ?? "", actual);
    }

    internal static string NormalizeGuid(string? g) => (g ?? "").Trim().Trim('{', '}').ToLowerInvariant();

    private static string Str(JsonElement o, string name) =>
        o.ValueKind == JsonValueKind.Object && o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
}
