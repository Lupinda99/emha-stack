using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

// Testvektoren aus vectors/ (erzeugt von make-vectors.mjs — einer unabhängigen JavaScript-
// Umsetzung, so wie der Server rechnet). Jeder Fall ist ein eigener Test.
internal static class Vectors
{
    public static string Dir => Path.Combine(AppContext.BaseDirectory, "vectors");

    public static JsonDocument Load(string file) => JsonDocument.Parse(File.ReadAllText(Path.Combine(Dir, file), Encoding.UTF8));

    public static IEnumerable<object[]> Names(string file)
    {
        using var doc = Load(file);
        return doc.RootElement.GetProperty("cases").EnumerateArray()
            .Select(c => new object[] { c.GetProperty("name").GetString()! }).ToList();
    }

    public static JsonElement Case(JsonDocument doc, string name) =>
        doc.RootElement.GetProperty("cases").EnumerateArray().Single(c => c.GetProperty("name").GetString() == name);

    // Die gültige Vertrauensliste (erster Fall in trustlist.json), geprüft mit dem Test-Releaseschlüssel.
    public static TrustList TrustList()
    {
        using var doc = Load("trustlist.json");
        var pem = doc.RootElement.GetProperty("release_public_key_pem").GetString()!;
        var signed = doc.RootElement.GetProperty("cases")[0].GetProperty("signed").GetRawText();
        var r = Core.TrustList.Verify(signed, pem);
        Assert.True(r.Ok, r.Error);
        return r.List!;
    }
}

public sealed class CanonicalJsonTests
{
    public static IEnumerable<object[]> Cases => Vectors.Names("canonical.json");

    [Theory]
    [MemberData(nameof(Cases))]
    public void Vector_matches_the_javascript_canonicalization(string name)
    {
        using var doc = Vectors.Load("canonical.json");
        var c = Vectors.Case(doc, name);
        var canonical = CanonicalJson.Canonicalize(c.GetProperty("input").GetString()!);
        Assert.Equal(c.GetProperty("canonical").GetString(), canonical);
        Assert.Equal(c.GetProperty("sha256").GetString(), CanonicalJson.Sha256Hex(canonical));
        Assert.True(CanonicalJson.IsCanonical(canonical));
    }

    [Theory]
    [InlineData("{\"a\":1,\"a\":2}")]          // doppelter Schlüssel: zwei Parser könnten Verschiedenes lesen
    [InlineData("{\"a\":{\"b\":1,\"b\":1}}")]
    [InlineData("[1e400]")]                    // nicht endlich
    [InlineData("{\"a\":1,}")]                 // kein JSON
    [InlineData("{\"a\":1} // Kommentar")]
    [InlineData("")]
    public void Ambiguous_or_invalid_json_is_rejected(string json)
    {
        Assert.Throws<FormatException>(() => CanonicalJson.Canonicalize(json));
        Assert.False(CanonicalJson.IsCanonical(json));
    }

    [Theory]
    [InlineData(1d, "1")]
    [InlineData(-0d, "0")]
    [InlineData(0.5, "0.5")]
    [InlineData(123.456, "123.456")]
    [InlineData(0.00123, "0.00123")]
    [InlineData(1e-7, "1e-7")]
    [InlineData(1e21, "1e+21")]
    [InlineData(1.5e300, "1.5e+300")]
    [InlineData(-2500d, "-2500")]
    [InlineData(4294967296d, "4294967296")]
    public void Numbers_follow_number_to_string(double value, string expected) =>
        Assert.Equal(expected, CanonicalJson.FormatNumber(value));

    [Fact]
    public void Base64_and_base64url_with_or_without_padding_decode_alike()
    {
        var bytes = new byte[] { 0xfb, 0xff, 0x01 };
        Assert.Equal(bytes, B64.Decode("+/8B"));
        Assert.Equal(bytes, B64.Decode("-_8B"));
        Assert.Equal(bytes, B64.Decode("-_8B="));
        Assert.Null(B64.Decode("ab$c"));
        Assert.Null(B64.Decode("a"));
        Assert.Equal("-_8B", B64.Url(bytes));
        Assert.Equal("-_8B", B64.NormalizeId("+/8B"));
        Assert.Equal("", B64.NormalizeId("***"));
    }
}

public sealed class TrustListTests
{
    public static IEnumerable<object[]> Cases => Vectors.Names("trustlist.json");

    [Theory]
    [MemberData(nameof(Cases))]
    public void Vector(string name)
    {
        using var doc = Vectors.Load("trustlist.json");
        var pem = doc.RootElement.GetProperty("release_public_key_pem").GetString()!;
        var c = Vectors.Case(doc, name);
        var r = TrustList.Verify(c.GetProperty("signed").GetRawText(), pem);
        Assert.Equal(c.GetProperty("expect").GetString() == "ok", r.Ok);
    }

    [Fact]
    public void Valid_list_reads_keys_and_revocation()
    {
        var list = Vectors.TrustList();
        Assert.Equal("example.test", list.RpId);
        Assert.Equal(3, list.Keys.Count);
        Assert.Equal(2, list.ActiveCount);
        Assert.Single(list.Keys, k => !k.Active);
        // kid in jeder Schreibweise auffindbar
        var kid = list.Keys[0].Kid;
        var asBase64 = Convert.ToBase64String(B64.Decode(kid)!);
        Assert.Same(list.Keys[0], list.Find(asBase64));
        Assert.Null(list.Find("AAAA"));
    }

    [Fact]
    public void The_real_release_key_does_not_accept_the_test_list()
    {
        using var doc = Vectors.Load("trustlist.json");
        var signed = doc.RootElement.GetProperty("cases")[0].GetProperty("signed").GetRawText();
        Assert.False(TrustList.Verify(signed, TestKeys.ProductionReleasePem).Ok);
    }

    [Fact]
    public void Strict_reading_of_the_list()
    {
        var release = new TestRelease();
        var good = TestRelease.Key();
        Assert.True(release.Verify(TestRelease.List(good)).Ok);
        // doppelte kid
        var dup = TestRelease.List(good, good);
        Assert.False(release.Verify(dup).Ok);
        // spki kein P-256 (P-384)
        using (var p384 = ECDsa.Create(ECCurve.NamedCurves.nistP384))
        {
            var bad = good with { Spki = Convert.ToBase64String(p384.ExportSubjectPublicKeyInfo()) };
            Assert.False(release.Verify(TestRelease.List(bad)).Ok);
        }
        // unbekanntes Verfahren: Eintrag wird übergangen, Liste bleibt gültig
        var rs = TestRelease.Key() with { Alg = "RS256" };
        var r = release.Verify(TestRelease.List(good, rs));
        Assert.True(r.Ok, r.Error);
        Assert.Single(r.List!.Keys);
        // Version 2 kennt der Agent nicht
        Assert.False(release.Verify(TestRelease.List(version: 2, keys: new[] { good })).Ok);
        // revoked_at unlesbar → gilt als widerrufen, nie als aktiv
        var odd = good with { RevokedAt = "\"irgendwann\"" };
        var ro = release.Verify(TestRelease.List(odd));
        Assert.True(ro.Ok, ro.Error);
        Assert.False(ro.List!.Keys[0].Active);
    }

    [Fact]
    public void Store_keeps_the_old_list_and_refuses_rollbacks()
    {
        var dir = Path.Combine(Path.GetTempPath(), "emha-trust-" + Guid.NewGuid().ToString("N"));
        try
        {
            var release = new TestRelease();
            var key = TestRelease.Key();
            var older = release.Sign(TestRelease.List(generatedAt: "2026-09-30T08:00:00.000Z", keys: new[] { key }));
            var newer = release.Sign(TestRelease.List(generatedAt: "2026-10-01T08:00:00.000Z", keys: new[] { key }));

            var store = new TrustListStore(dir, release.Pem);
            Assert.Equal(TrustListStore.Outcome.Accepted, store.Offer(newer, "\"e1\"").Outcome);
            Assert.Equal("\"e1\"", store.Etag);
            Assert.Equal(TrustListStore.Outcome.Unchanged, store.Offer(newer, "\"e2\"").Outcome);
            Assert.Equal("\"e2\"", store.Etag);

            // Rückspielen einer älteren, gültig signierten Liste
            var (outcome, message) = store.Offer(older, "\"e0\"");
            Assert.Equal(TrustListStore.Outcome.Rejected, outcome);
            Assert.Contains("älter", message);
            Assert.Equal(new DateTime(2026, 10, 1, 8, 0, 0, DateTimeKind.Utc), store.Current!.GeneratedAtUtc);

            // Kaputte Antwort: alte Liste bleibt
            Assert.Equal(TrustListStore.Outcome.Rejected, store.Offer("{\"trustlist\":{}}", "").Outcome);
            Assert.NotNull(store.Current);

            // Neustart: gespeicherte Liste wird erneut geprüft und geladen
            var again = new TrustListStore(dir, release.Pem);
            Assert.Contains("geladen", again.Load());
            Assert.NotNull(again.Current);
            Assert.Equal("\"e2\"", again.Etag);

            // Auf der Platte verändert → beim Laden verworfen
            var file = Path.Combine(dir, TrustListStore.FileName);
            File.WriteAllText(file, File.ReadAllText(file).Replace("2026-10-01T08:00:00.000Z", "2027-10-01T08:00:00.000Z"));
            var tampered = new TrustListStore(dir, release.Pem);
            Assert.Contains("verworfen", tampered.Load());
            Assert.Null(tampered.Current);
        }
        finally
        {
            try { Directory.Delete(dir, true); } catch { }
        }
    }

    [Theory]
    [InlineData("\"abc\"", "\"abc\"")]
    [InlineData("W/\"x-1\"", "W/\"x-1\"")]
    [InlineData("abc\r\nX-Evil: 1", "")]
    [InlineData("", "")]
    public void Etag_is_sanitized(string raw, string expected) => Assert.Equal(expected, TrustListStore.SafeEtag(raw));
}

public sealed class CommandSignatureTests
{
    public static IEnumerable<object[]> Cases => Vectors.Names("commands.json");

    private static (AgentIdentity Identity, DateTime Now) Context(JsonDocument doc)
    {
        var a = doc.RootElement.GetProperty("agent");
        var identity = new AgentIdentity(a.GetProperty("machine_guid").GetString()!, a.GetProperty("agent_id").GetInt64(), a.GetProperty("customer_id").GetInt64());
        Assert.True(TrustList.TryTime(doc.RootElement.GetProperty("now").GetString(), out var now));
        return (identity, now);
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Vector(string name)
    {
        using var doc = Vectors.Load("commands.json");
        var c = Vectors.Case(doc, name);
        var (identity, now) = Context(doc);
        var trust = c.TryGetProperty("without_trustlist", out var w) && w.ValueKind == JsonValueKind.True ? null : Vectors.TrustList();
        var check = CommandSignature.Verify(c.GetProperty("command"), identity, trust, now);
        Assert.True(c.GetProperty("expect").GetString() == check.Class, $"{name}: erwartet {c.GetProperty("expect").GetString()}, erhalten {check.Class} ({check.Reason})");
    }

    private static JsonElement FirstOk(JsonDocument doc) =>
        doc.RootElement.GetProperty("cases").EnumerateArray().First(c => c.GetProperty("expect").GetString() == "ok").GetProperty("command");

    [Fact]
    public void Unknown_agent_identity_never_passes()
    {
        using var doc = Vectors.Load("commands.json");
        var (identity, now) = Context(doc);
        var cmd = FirstOk(doc);
        var trust = Vectors.TrustList();
        Assert.True(CommandSignature.Verify(cmd, identity, trust, now).Ok);
        Assert.Equal(SignatureClass.Mismatch, CommandSignature.Verify(cmd, identity with { AgentId = null }, trust, now).Class);
        Assert.Equal(SignatureClass.Mismatch, CommandSignature.Verify(cmd, identity with { CustomerId = null }, trust, now).Class);
        Assert.Equal(SignatureClass.Mismatch, CommandSignature.Verify(cmd, identity with { MachineGuid = "" }, trust, now).Class);
        // Schreibweise der MachineGuid aus der Registry spielt keine Rolle
        var braces = identity with { MachineGuid = "{" + identity.MachineGuid.ToUpperInvariant() + "}" };
        Assert.True(CommandSignature.Verify(cmd, braces, trust, now).Ok);
    }

    [Fact]
    public void Clock_tolerance_is_five_minutes_on_both_sides()
    {
        using var doc = Vectors.Load("commands.json");
        var (identity, now) = Context(doc);
        var cmd = FirstOk(doc);   // not_before = now − 1 min, expires_at = now + 10 min
        var trust = Vectors.TrustList();
        Assert.True(CommandSignature.Verify(cmd, identity, trust, now.AddMinutes(-5.9)).Ok);
        Assert.Equal(SignatureClass.Expired, CommandSignature.Verify(cmd, identity, trust, now.AddMinutes(-6.1)).Class);
        Assert.True(CommandSignature.Verify(cmd, identity, trust, now.AddMinutes(14.9)).Ok);
        Assert.Equal(SignatureClass.Expired, CommandSignature.Verify(cmd, identity, trust, now.AddMinutes(15.1)).Class);
    }

    [Fact]
    public void Signature_object_as_json_string_is_unpacked_but_garbage_is_invalid()
    {
        using var doc = Vectors.Load("commands.json");
        var (identity, now) = Context(doc);
        var trust = Vectors.TrustList();
        JsonElement Changed(Action<JsonNode> change)
        {
            var node = JsonNode.Parse(FirstOk(doc).GetRawText())!;
            change(node);
            return JsonDocument.Parse(node.ToJsonString()).RootElement;
        }
        var asString = Changed(n => n["signature"] = n["signature"]!.ToJsonString());
        Assert.True(CommandSignature.Verify(asString, identity, trust, now).Ok);
        Assert.Equal(SignatureClass.Invalid, CommandSignature.Verify(Changed(n => n["signature"] = "kein json"), identity, trust, now).Class);
        Assert.Equal(SignatureClass.Invalid, CommandSignature.Verify(Changed(n => n["signature"]!["v"] = 2), identity, trust, now).Class);
        Assert.Equal(SignatureClass.Missing, CommandSignature.Verify(Changed(n => n["signature"] = null), identity, trust, now).Class);
        Assert.Equal(SignatureClass.Invalid, CommandSignature.Verify(Changed(n => n["signature"]!["kid"] = "***"), identity, trust, now).Class);
    }

    [Theory]
    [InlineData("https://example.test", true)]
    [InlineData("https://doku.example.test", true)]
    [InlineData("https://a.b.example.test", true)]
    [InlineData("https://DOKU.Example.Test", true)]
    [InlineData("https://example.test:8443", false)]
    [InlineData("https://example.test/", false)]
    [InlineData("https://evilexample.test", false)]
    [InlineData("https://example.test.evil.test", false)]
    [InlineData("http://example.test", false)]
    [InlineData("https://user@example.test", false)]
    [InlineData("", false)]
    public void Origin_rules(string origin, bool ok) => Assert.Equal(ok, CommandSignature.OriginMatches(origin, "example.test"));

    [Fact]
    public void Reasons_never_contain_parameter_values()
    {
        using var doc = Vectors.Load("commands.json");
        var (identity, now) = Context(doc);
        var trust = Vectors.TrustList();
        foreach (var c in doc.RootElement.GetProperty("cases").EnumerateArray())
        {
            var check = CommandSignature.Verify(c.GetProperty("command"), identity, trust, now);
            Assert.DoesNotContain("Remove-Item", check.Text);
            Assert.DoesNotContain("geheim", check.Text);
            Assert.DoesNotContain("Get-Service", check.Text);
        }
    }
}

public sealed class SignaturePolicyTests
{
    [Theory]
    [InlineData(null, "off")]
    [InlineData("", "off")]
    [InlineData("off", "off")]
    [InlineData("WARN", "warn")]
    [InlineData(" enforce ", "enforce")]
    [InlineData("strict", "off")]
    public void Mode_parsing(string? text, string expected) => Assert.Equal(expected, SignaturePolicy.Name(SignaturePolicy.ParseMode(text)));

    [Theory]
    [InlineData("RUN_POWERSHELL", false, true)]
    [InlineData("RUN_CMD", false, true)]
    [InlineData("RUN_SCRIPT", false, true)]
    [InlineData("TERMINAL_OPEN", false, true)]
    [InlineData("FILE_PUSH", false, true)]
    [InlineData("FILE_DELETE", false, true)]
    [InlineData("FILE_COPY", false, true)]
    [InlineData("REG_SET_VALUE", false, true)]
    [InlineData("REG_DELETE_KEY", false, true)]
    [InlineData("REBOOT", true, true)]
    [InlineData("REBOOT", false, false)]
    [InlineData("RUN_INVENTORY", true, false)]
    [InlineData("RUN_METRICS", true, false)]
    [InlineData("RESTART_SERVICE", true, false)]
    [InlineData("PROCESS_LIST", true, false)]
    [InlineData("FILE_LIST", true, false)]
    [InlineData("FILE_PULL", true, false)]
    [InlineData("REG_LIST", true, false)]
    [InlineData("WINGET_INSTALL", true, false)]
    [InlineData("CANCEL_COMMAND", true, false)]
    public void Required_types(string type, bool serverClass, bool expected) => Assert.Equal(expected, SignaturePolicy.Requires(type, serverClass));

    [Theory]
    [InlineData("WinNT", false)]
    [InlineData("winnt", false)]
    [InlineData("ServerNT", true)]
    [InlineData("LanmanNT", true)]
    [InlineData("", true)]
    [InlineData(null, true)]
    public void Server_class_from_product_type(string? productType, bool expected) => Assert.Equal(expected, SignaturePolicy.IsServerClass(productType));

    [Fact]
    public void Decision_matrix()
    {
        var ok = new SignatureCheck(SignatureClass.Ok, "", "abcdefghij");
        var bad = new SignatureCheck(SignatureClass.Mismatch, "params_sha256 passt nicht");

        // off: wie bisher, nichts melden
        Assert.Equal(new SignaturePolicy.Decision(true, false, "", ""), SignaturePolicy.Decide(SignaturePolicy.Mode.Off, true, bad));
        // nicht signaturpflichtig: egal welcher Modus
        Assert.False(SignaturePolicy.Decide(SignaturePolicy.Mode.Enforce, false, null).Report);
        Assert.True(SignaturePolicy.Decide(SignaturePolicy.Mode.Enforce, false, null).Execute);

        // warn: ausführen, Klasse melden
        var w = SignaturePolicy.Decide(SignaturePolicy.Mode.Warn, true, bad);
        Assert.True(w.Execute);
        Assert.True(w.Report);
        Assert.Equal("mismatch", w.Class);

        // enforce: nur ok
        var e = SignaturePolicy.Decide(SignaturePolicy.Mode.Enforce, true, bad);
        Assert.False(e.Execute);
        Assert.StartsWith("Signatur: mismatch", e.Text);
        var eo = SignaturePolicy.Decide(SignaturePolicy.Mode.Enforce, true, ok);
        Assert.True(eo.Execute);
        Assert.Equal("ok", eo.Class);
        // enforce ohne Prüfergebnis: nie ausführen (kein „fail open")
        Assert.False(SignaturePolicy.Decide(SignaturePolicy.Mode.Enforce, true, null).Execute);
    }
}

// Ein eigener Releaseschlüssel nur für Tests der Vertrauensliste (Rückspielschutz, strenges Lesen).
internal sealed class TestRelease
{
    private readonly ECDsa _key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
    public string Pem => _key.ExportSubjectPublicKeyInfoPem();

    internal sealed record KeyEntry(string Kid, string Spki, string Alg = "ES256", string RevokedAt = "null");

    public static KeyEntry Key()
    {
        using var k = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        return new(B64.Url(RandomNumberGenerator.GetBytes(32)), Convert.ToBase64String(k.ExportSubjectPublicKeyInfo()));
    }

    public static string List(params KeyEntry[] keys) => List("2026-10-01T08:00:00.000Z", 1, keys);

    public static string List(string generatedAt = "2026-10-01T08:00:00.000Z", int version = 1, params KeyEntry[] keys) =>
        $"{{\"v\":{version},\"rp_id\":\"example.test\",\"generated_at\":\"{generatedAt}\",\"keys\":[" +
        string.Join(",", keys.Select(k => $"{{\"kid\":\"{k.Kid}\",\"user\":\"t\",\"alg\":\"{k.Alg}\",\"spki\":\"{k.Spki}\",\"name\":\"n\",\"created_at\":\"2026-09-30T00:00:00Z\",\"revoked_at\":{k.RevokedAt}}}")) +
        "]}";

    public string Sign(string listJson)
    {
        var sig = _key.SignData(Encoding.UTF8.GetBytes(CanonicalJson.Canonicalize(listJson)), HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
        return $"{{\"trustlist\":{listJson},\"sig\":\"{Convert.ToBase64String(sig)}\",\"signed_at\":\"2026-10-01T08:01:00Z\"}}";
    }

    public TrustList.VerifyResult Verify(string listJson) => TrustList.Verify(Sign(listJson), Pem);
}

internal static class TestKeys
{
    // Der echte öffentliche Release-Schlüssel (UpdateKeys.PublicKeyPem) — die Testlisten dürfen
    // damit nie durchgehen.
    public const string ProductionReleasePem = """
        -----BEGIN PUBLIC KEY-----
        MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEgeXz96gSLoBjfl+tBNZ/6cmJjWbZ
        EEzmU52nwau06NiZlNvSG7V5JT3bJWeXosehXzLyHR+1LWPHHuOIEI/BMw==
        -----END PUBLIC KEY-----
        """;
}
