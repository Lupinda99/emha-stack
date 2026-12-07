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
    private static readonly DateTime Now = new(2026, 10, 2, 10, 0, 0, DateTimeKind.Utc);

    [Theory]
    [MemberData(nameof(Cases))]
    public void Vector(string name)
    {
        using var doc = Vectors.Load("trustlist.json");
        var pem = doc.RootElement.GetProperty("release_public_key_pem").GetString()!;
        var c = Vectors.Case(doc, name);
        var r = TrustList.Verify(c.GetProperty("signed").GetRawText(), pem);
        Assert.Equal(c.GetProperty("expect").GetString() == "ok", r.Ok);
        // Review M3: Mindestmodus wie im Server (fehlt das Feld: off)
        if (r.Ok && c.TryGetProperty("min_mode", out var mm)) Assert.Equal(mm.GetString(), r.List!.MinMode);
    }

    // Review M3: signierter Mindestmodus — fehlt das Feld, gilt off; jeder fremde Wert macht die Liste ungültig.
    [Theory]
    [InlineData(null, true, "off")]
    [InlineData("\"off\"", true, "off")]
    [InlineData("\"warn\"", true, "warn")]
    [InlineData("\"enforce\"", true, "enforce")]
    [InlineData("\"Enforce\"", false, "")]
    [InlineData("\"strict\"", false, "")]
    [InlineData("null", false, "")]
    [InlineData("2", false, "")]
    [InlineData("\"\"", false, "")]
    public void Min_mode_is_read_strictly(string? json, bool ok, string expected)
    {
        var release = new TestRelease();
        var r = release.Verify(TestRelease.ListWithMinMode(json, TestRelease.Key()));
        Assert.Equal(ok, r.Ok);
        if (ok) Assert.Equal(expected, r.List!.MinMode);
        else Assert.Contains("min_mode", r.Error);
    }

    [Fact]
    public void Store_refuses_lists_from_the_future_and_same_stand_with_other_content()
    {
        var dir = Path.Combine(Path.GetTempPath(), "emha-trust-" + Guid.NewGuid().ToString("N"));
        try
        {
            var release = new TestRelease();
            var key = TestRelease.Key();
            var store = new TrustListStore(dir, release.Pem);
            // Stand 11 min vor der Uhr: abgelehnt (Review N4); 9 min: angenommen (Uhrtoleranz)
            var future = release.Sign(TestRelease.List(generatedAt: "2026-10-02T10:11:00.000Z", keys: new[] { key }));
            var (outcome, message) = store.Offer(future, "\"f\"", Now);
            Assert.Equal(TrustListStore.Outcome.Rejected, outcome);
            Assert.Contains("Zukunft", message);
            Assert.Null(store.Current);
            var enforceList = TestRelease.ListWithMinMode("\"enforce\"", key).Replace("2026-10-01T08:00:00.000Z", "2026-10-02T10:09:00.000Z");
            var (o1, m1) = store.Offer(release.Sign(enforceList), "\"s\"", Now);
            Assert.Equal(TrustListStore.Outcome.Accepted, o1);
            Assert.Contains("Mindestmodus enforce", m1);
            // Dieselbe Liste neu signiert (anderes sig): unverändert
            Assert.Equal(TrustListStore.Outcome.Unchanged, store.Offer(release.Sign(enforceList), "\"s1\"", Now).Outcome);
            // Gleicher Stand, aber schwächerer Mindestmodus: abgelehnt — der Server könnte sonst hin und her schalten
            var offList = TestRelease.ListWithMinMode("\"off\"", key).Replace("2026-10-01T08:00:00.000Z", "2026-10-02T10:09:00.000Z");
            var (o2, m2) = store.Offer(release.Sign(offList), "\"s2\"", Now);
            Assert.Equal(TrustListStore.Outcome.Rejected, o2);
            Assert.Contains("gleicher Stand", m2);
            Assert.Equal("enforce", store.Current!.MinMode);
            // Ein neuerer Stand ohne Mindestmodus senkt ihn (nur so geht Senken)
            var newer = release.Sign(TestRelease.List(generatedAt: "2026-10-02T10:09:30.000Z", keys: new[] { key }));
            Assert.Equal(TrustListStore.Outcome.Accepted, store.Offer(newer, "\"n\"", Now).Outcome);
            Assert.Equal("off", store.Current!.MinMode);
        }
        finally
        {
            try { Directory.Delete(dir, true); } catch { }
        }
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
            Assert.Equal(TrustListStore.Outcome.Accepted, store.Offer(newer, "\"e1\"", Now).Outcome);
            Assert.Equal("\"e1\"", store.Etag);
            Assert.Equal(TrustListStore.Outcome.Unchanged, store.Offer(newer, "\"e2\"", Now).Outcome);
            Assert.Equal("\"e2\"", store.Etag);

            // Rückspielen einer älteren, gültig signierten Liste
            var (outcome, message) = store.Offer(older, "\"e0\"", Now);
            Assert.Equal(TrustListStore.Outcome.Rejected, outcome);
            Assert.Contains("älter", message);
            Assert.Equal(new DateTime(2026, 10, 1, 8, 0, 0, DateTimeKind.Utc), store.Current!.GeneratedAtUtc);

            // Kaputte Antwort: alte Liste bleibt
            Assert.Equal(TrustListStore.Outcome.Rejected, store.Offer("{\"trustlist\":{}}", "", Now).Outcome);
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

    [Fact]
    public void Origin_must_be_the_agents_own_server_when_given()
    {
        using var doc = Vectors.Load("commands.json");
        var (identity, now) = Context(doc);
        var trust = Vectors.TrustList();
        var viaDoku = Vectors.Case(doc, "gültig: RUN_POWERSHELL, Schlüssel A").GetProperty("command");
        var viaApex = Vectors.Case(doc, "gültig: Origin ist die Domain selbst").GetProperty("command");
        Assert.True(CommandSignature.Verify(viaDoku, identity, trust, now, "doku.example.test").Ok);
        Assert.True(CommandSignature.Verify(viaDoku, identity, trust, now, "DOKU.example.test").Ok);
        // Format §4.2 ließe jede Unterdomain zu — der Agent nimmt nur seinen eigenen Server.
        var apex = CommandSignature.Verify(viaApex, identity, trust, now, "doku.example.test");
        Assert.Equal(SignatureClass.Invalid, apex.Class);
        Assert.Contains("Server dieses Agenten", apex.Reason);
        Assert.Equal(SignatureClass.Invalid, CommandSignature.Verify(viaDoku, identity, trust, now, "kunde.sites.example.test").Class);
    }

    [Fact]
    public void Command_signatures_carry_their_expiry_script_signatures_do_not()
    {
        using var doc = Vectors.Load("commands.json");
        var (identity, now) = Context(doc);
        var trust = Vectors.TrustList();
        var ps = CommandSignature.Verify(Vectors.Case(doc, "gültig: RUN_POWERSHELL, Schlüssel A").GetProperty("command"), identity, trust, now);
        Assert.Equal(now.AddMinutes(10), ps.ExpiresAtUtc);
        var scriptOnly = CommandSignature.Verify(Vectors.Case(doc, "gültig: RUN_SCRIPT nur mit Skriptsignatur (Stufe 1)").GetProperty("command"), identity, trust, now);
        Assert.True(scriptOnly.Ok);
        Assert.Null(scriptOnly.ExpiresAtUtc);
        var both = CommandSignature.Verify(Vectors.Case(doc, "gültig: RUN_SCRIPT mit Skript- und Befehlssignatur samt Geheimnissen").GetProperty("command"), identity, trust, now);
        Assert.True(both.Ok);
        Assert.NotNull(both.ExpiresAtUtc);
    }

    [Fact]
    public void A_hijacked_server_clock_cannot_revive_an_expired_signature()
    {
        using var doc = Vectors.Load("commands.json");
        var (identity, signedAt) = Context(doc);
        var trust = Vectors.TrustList();
        var cmd = FirstOk(doc);   // gültig bis signedAt + 10 min
        var clock = new ClockSync();
        var local = signedAt.AddDays(3);
        // Der Server behauptet, es sei noch signedAt (Versatz −3 Tage) …
        Assert.True(clock.Update(signedAt.ToString("o"), local, local));
        Assert.Equal(signedAt, clock.ServerNow(local));
        // … für Signaturen zählt der Versatz aber höchstens 24 h: weiterhin abgelaufen.
        var bounded = clock.BoundedServerNow(local, ClockSync.SignatureMaxSkew);
        Assert.Equal(local.AddHours(-24), bounded);
        Assert.Equal(SignatureClass.Expired, CommandSignature.Verify(cmd, identity, trust, bounded).Class);
        // Eine normal falsch gehende Geräteuhr (20 min) wird dagegen voll ausgeglichen.
        var drift = new ClockSync();
        Assert.True(drift.Update(signedAt.ToString("o"), signedAt.AddMinutes(20), signedAt.AddMinutes(20)));
        Assert.True(CommandSignature.Verify(cmd, identity, trust, drift.BoundedServerNow(signedAt.AddMinutes(20), ClockSync.SignatureMaxSkew)).Ok);
        Assert.Equal(signedAt.AddMinutes(1), new ClockSync().BoundedServerNow(signedAt.AddMinutes(1), ClockSync.SignatureMaxSkew));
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

// Review Welle H: N2 (Zeitpunkte nur als ISO 8601 wie der Server) und N3 (ungültiges UTF-8 in
// clientDataJSON ist „invalid" mit Grund, keine Ausnahme).
public sealed class IsoTimeAndClientDataTests
{
    [Theory]
    [InlineData("2026-10-05T10:00:00Z", "2026-10-05T10:00:00.0000000Z")]
    [InlineData("2026-10-05T10:00:00.123Z", "2026-10-05T10:00:00.1230000Z")]
    [InlineData("2026-10-05T10:00:00.123456789Z", "2026-10-05T10:00:00.1234567Z")]
    [InlineData("2026-10-05 10:00Z", "2026-10-05T10:00:00.0000000Z")]
    [InlineData("2026-10-05t10:00z", "2026-10-05T10:00:00.0000000Z")]
    [InlineData("2026-10-05T10:00:00", "2026-10-05T10:00:00.0000000Z")]
    [InlineData("2026-10-05T12:00:00+02:00", "2026-10-05T10:00:00.0000000Z")]
    [InlineData("2026-10-05T12:00:00+0200", "2026-10-05T10:00:00.0000000Z")]
    [InlineData("2026-10-05T08:30:00-01:30", "2026-10-05T10:00:00.0000000Z")]
    [InlineData(" 2026-10-05T10:00:00Z ", "2026-10-05T10:00:00.0000000Z")]
    [InlineData("2026-10-05T10:00:00.1234567+00:00", "2026-10-05T10:00:00.1234567Z")]
    public void Time_accepts_iso_8601_like_the_server(string text, string expected)
    {
        Assert.True(TrustList.TryTime(text, out var t));
        Assert.Equal(DateTimeKind.Utc, t.Kind);
        Assert.Equal(expected, t.ToString("o", System.Globalization.CultureInfo.InvariantCulture));
    }

    [Theory]
    [InlineData("05.10.2026 10:00")]
    [InlineData("10/05/2026 10:00:00")]
    [InlineData("Oct 5 2026 10:00")]
    [InlineData("Mon, 05 Oct 2026 10:00:00 GMT")]
    [InlineData("2026-10-05")]
    [InlineData("2026-10-05T10")]
    [InlineData("2026-10-05T10:00:00 Z")]
    [InlineData("2026-10-05T10:00:00UTC")]
    [InlineData("2026-02-30T10:00:00Z")]
    [InlineData("2026-10-05T24:00:00Z")]
    [InlineData("2026-10-05T10:00:60Z")]
    [InlineData("2026-10-05T10:00:00+25:00")]
    [InlineData("2026-10-05T10:00:00+01:60")]
    [InlineData("0000-01-01T00:00:00Z")]
    [InlineData("٢٠٢٦-10-05T10:00:00Z")]
    [InlineData("")]
    [InlineData(null)]
    public void Time_rejects_every_other_form(string? text) => Assert.False(TrustList.TryTime(text, out _));

    private static byte[] ClientDataWithBrokenUtf8() =>
        Encoding.ASCII.GetBytes("{\"type\":\"webauthn.get").Concat(new byte[] { 0xC3, 0x28 })
            .Concat(Encoding.ASCII.GetBytes("\",\"challenge\":\"x\",\"origin\":\"https://doku.example.test\"}")).ToArray();

    [Fact]
    public void Client_data_with_invalid_utf8_has_a_reason_instead_of_an_exception()
    {
        var why = CommandSignature.CheckClientData(ClientDataWithBrokenUtf8(), new byte[32], "example.test");
        Assert.Equal("clientDataJSON enthält ungültiges UTF-8", why);
    }

    [Fact]
    public void Command_with_invalid_utf8_client_data_is_invalid()
    {
        using var doc = Vectors.Load("commands.json");
        var a = doc.RootElement.GetProperty("agent");
        var identity = new AgentIdentity(a.GetProperty("machine_guid").GetString()!, a.GetProperty("agent_id").GetInt64(), a.GetProperty("customer_id").GetInt64());
        Assert.True(TrustList.TryTime(doc.RootElement.GetProperty("now").GetString(), out var now));
        var ok = doc.RootElement.GetProperty("cases").EnumerateArray().First(c => c.GetProperty("expect").GetString() == "ok").GetProperty("command");
        var node = JsonNode.Parse(ok.GetRawText())!;
        node["signature"]!["client_data"] = Convert.ToBase64String(ClientDataWithBrokenUtf8()).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        var check = CommandSignature.Verify(JsonDocument.Parse(node.ToJsonString()).RootElement, identity, Vectors.TrustList(), now);
        Assert.Equal(SignatureClass.Invalid, check.Class);
        Assert.Contains("UTF-8", check.Reason);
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
    [InlineData("SHUTDOWN", true, true)]
    [InlineData("SHUTDOWN", false, false)]
    [InlineData("REBOOT_PROMPT", true, true)]       // startet ohne angemeldeten Benutzer sofort neu
    [InlineData("REBOOT_PROMPT", false, false)]
    [InlineData("REMOTE_INSTALL", false, true)]     // lädt eine EXE und startet sie als SYSTEM
    [InlineData("LAPS_ROTATE", true, false)]
    [InlineData("UNINSTALL_AGENT", true, false)]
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

    // Review Agent-Paket B Nr. 4: lokale Konten ändern nur signiert — unabhängig von der Richtlinie (auch „aus“/„warnen“).
    [Theory]
    [InlineData("LOCALUSER_CREATE", "off", "enforce")]
    [InlineData("LOCALUSER_PASSWORD", "warn", "enforce")]
    [InlineData("LOCALUSER_ENABLE", "off", "enforce")]
    [InlineData("LOCALUSER_GROUP", "enforce", "enforce")]
    [InlineData("LOCALUSER_LIST", "off", "off")]
    [InlineData("RUN_POWERSHELL", "warn", "warn")]
    [InlineData("RUN_POWERSHELL", "off", "off")]
    public void Local_user_changes_always_enforced(string type, string policy, string expected) =>
        Assert.Equal(expected, SignaturePolicy.Name(SignaturePolicy.ModeFor(type, SignaturePolicy.ParseMode(policy))));

    [Fact]
    public void Local_user_change_without_signature_is_not_executed_even_with_policy_off()
    {
        var mode = SignaturePolicy.ModeFor("LOCALUSER_PASSWORD", SignaturePolicy.Mode.Off);
        var d = SignaturePolicy.Decide(mode, SignaturePolicy.Requires("LOCALUSER_PASSWORD", false), new SignatureCheck(SignatureClass.Missing, "keine Signatur"));
        Assert.False(d.Execute);
    }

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

    // Review M3: die signierte Vertrauensliste hebt den Modus der (unsignierten) Richtlinie an, senkt ihn nie.
    [Theory]
    [InlineData("off", "\"enforce\"", "enforce", true)]
    [InlineData("warn", "\"enforce\"", "enforce", true)]
    [InlineData("off", "\"warn\"", "warn", true)]
    [InlineData("enforce", "\"warn\"", "enforce", false)]
    [InlineData("enforce", "\"off\"", "enforce", false)]
    [InlineData("warn", null, "warn", false)]
    [InlineData("enforce", "\"enforce\"", "enforce", false)]
    public void Effective_mode_is_the_stricter_of_policy_and_trust_list(string policy, string? minModeJson, string expected, bool fromList)
    {
        var list = new TestRelease().Verify(TestRelease.ListWithMinMode(minModeJson, TestRelease.Key())).List!;
        var choice = SignaturePolicy.EffectiveMode(SignaturePolicy.ParseMode(policy), list);
        Assert.Equal(expected, SignaturePolicy.Name(choice.Mode));
        Assert.Equal(fromList, choice.FromTrustList);
        if (fromList) Assert.Contains("erzwungen durch die Vertrauensliste", choice.Text);
    }

    [Fact]
    public void Without_a_valid_trust_list_the_policy_decides_and_rejections_name_the_list()
    {
        Assert.Equal(new SignaturePolicy.ModeChoice(SignaturePolicy.Mode.Off, false), SignaturePolicy.EffectiveMode(SignaturePolicy.Mode.Off, null));
        var fromList = new SignaturePolicy.ModeChoice(SignaturePolicy.Mode.Enforce, true);
        var missing = new SignatureCheck(SignatureClass.Missing, "Befehlssignatur fehlt");
        var rejected = SignaturePolicy.WithSource(SignaturePolicy.Decide(SignaturePolicy.Mode.Enforce, true, missing), fromList);
        Assert.False(rejected.Execute);
        Assert.StartsWith("Signatur: missing — Befehlssignatur fehlt", rejected.Text);
        Assert.EndsWith("(Modus „enforce“ erzwungen durch die Vertrauensliste)", rejected.Text);
        // ausgeführt (warn) oder aus der Richtlinie: Text bleibt
        var warn = SignaturePolicy.Decide(SignaturePolicy.Mode.Warn, true, missing);
        Assert.Same(warn, SignaturePolicy.WithSource(warn, new SignaturePolicy.ModeChoice(SignaturePolicy.Mode.Warn, true)));
        var policy = SignaturePolicy.Decide(SignaturePolicy.Mode.Enforce, true, missing);
        Assert.Same(policy, SignaturePolicy.WithSource(policy, new SignaturePolicy.ModeChoice(SignaturePolicy.Mode.Enforce, false)));
    }

    // Review Welle H: die Skriptsignatur bindet keine Argumente; cmd.exe setzt %EMHA_NAME% als Text in die Zeile.
    private static JsonElement Cmd(string language, string args, string secrets = "null") =>
        JsonDocument.Parse($"{{\"id\":\"x\",\"type\":\"RUN_SCRIPT\",\"params\":{{\"versionId\":1,\"args\":{args}}},\"secrets\":{secrets}," +
                           $"\"script\":{{\"language\":\"{language}\",\"body\":\"ping %EMHA_ZIEL%\"}}}}").RootElement.Clone();

    [Theory]
    [InlineData("a & calc")]
    [InlineData("a|b")]
    [InlineData("a>b")]
    [InlineData("a<b")]
    [InlineData("a^b")]
    [InlineData("\\\"x\\\"")]
    [InlineData("(x)")]
    [InlineData("%PATH%")]
    [InlineData("!x!")]
    [InlineData("a\\r\\nb")]
    [InlineData("tab\\there")]
    public void Cmd_arguments_with_shell_characters_are_unbound(string jsonValue)
    {
        var why = SignaturePolicy.UnboundCmdArgument(Cmd("cmd", $"{{\"Ziel\":\"{jsonValue}\"}}"));
        Assert.Contains("Argument „Ziel“", why);
        Assert.Contains("cmd.exe", why);
    }

    [Fact]
    public void Cmd_rule_covers_secrets_never_shows_values_and_spares_powershell()
    {
        var secret = SignaturePolicy.UnboundCmdArgument(Cmd("cmd", "{\"Ziel\":\"srv-01\"}", "{\"Kennwort\":\"geheim&x\"}"));
        Assert.Contains("Geheimnis „Kennwort“", secret);
        Assert.DoesNotContain("geheim", secret);
        Assert.Equal("", SignaturePolicy.UnboundCmdArgument(Cmd("cmd", "{\"Ziel\":\"srv-01.example.test\",\"Pfad\":\"C:\\\\Daten\\\\Export_2026\",\"Port\":443,\"An\":true}", "{\"Kennwort\":\"Sommer2026-x\"}")));
        Assert.Equal("", SignaturePolicy.UnboundCmdArgument(Cmd("powershell", "{\"Ziel\":\"a & calc\"}", "{\"Kennwort\":\"|\"}")));
        Assert.Equal("", SignaturePolicy.UnboundCmdArgument(Cmd("cmd", "null")));
    }

    [Fact]
    public void Argument_rule_only_downgrades_a_valid_script_only_signature()
    {
        var bad = Cmd("cmd", "{\"Ziel\":\"a&b\"}");
        var scriptOnly = new SignatureCheck(SignatureClass.Ok, "", "abcdefghij");
        var r = SignaturePolicy.ArgumentRule("RUN_SCRIPT", bad, scriptOnly);
        Assert.Equal(SignatureClass.Mismatch, r.Class);
        Assert.Equal("abcdefghij", r.Kid);
        Assert.False(SignaturePolicy.Decide(SignaturePolicy.Mode.Enforce, true, r).Execute);
        Assert.True(SignaturePolicy.Decide(SignaturePolicy.Mode.Warn, true, r).Execute);   // warn: läuft, meldet die Klasse
        // Mit Befehlssignatur (sie bindet params und Geheimnisse) gilt die Regel nicht.
        var withCommand = new SignatureCheck(SignatureClass.Ok, "", "abcdefghij", new DateTime(2026, 10, 2, 10, 0, 0, DateTimeKind.Utc));
        Assert.Same(withCommand, SignaturePolicy.ArgumentRule("RUN_SCRIPT", bad, withCommand));
        // Andere Typen und schon abgelehnte Prüfungen bleiben, wie sie sind.
        Assert.Same(scriptOnly, SignaturePolicy.ArgumentRule("RUN_CMD", bad, scriptOnly));
        var missing = new SignatureCheck(SignatureClass.Missing, "Skriptsignatur fehlt");
        Assert.Same(missing, SignaturePolicy.ArgumentRule("RUN_SCRIPT", bad, missing));
        Assert.Same(scriptOnly, SignaturePolicy.ArgumentRule("RUN_SCRIPT", Cmd("cmd", "{\"Ziel\":\"srv-01\"}"), scriptOnly));
    }
}

public sealed class SignedReplayGuardTests
{
    private static readonly DateTime T0 = new(2026, 10, 2, 10, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void Executed_ids_stay_blocked_until_the_signature_is_safely_over()
    {
        var g = new SignedReplayGuard();
        const string id = "9b2f6a1c-0d3e-4f5a-8b6c-000000000001";
        Assert.False(g.Seen(id, T0));
        g.Remember(id, T0.AddMinutes(10), T0);
        Assert.True(g.Seen(id.ToUpperInvariant(), T0.AddDays(1)));
        // Sicher vorbei = Ablauf + 5 min Toleranz + 2 × 24 h maximale Uhrverschiebung (eigene Uhr)
        var keep = SignedReplayGuard.KeepUntil(T0.AddMinutes(10));
        Assert.Equal(T0.AddMinutes(15).AddHours(48), keep);
        Assert.True(g.Seen(id, keep));
        Assert.False(g.Seen(id, keep.AddSeconds(1)));
    }

    [Fact]
    public void Roundtrip_prune_and_cap()
    {
        var g = new SignedReplayGuard();
        g.Remember("a", T0, T0);
        g.Remember("b", T0.AddDays(5), T0);
        var back = SignedReplayGuard.Parse(g.Serialize());
        Assert.Equal(2, back.Count);
        Assert.True(back.Seen("b", T0.AddDays(6)));
        // Beim nächsten Merken fällt Abgelaufenes weg
        back.Remember("c", T0.AddDays(10), T0.AddDays(4));
        Assert.Equal(2, back.Count);
        Assert.False(back.Seen("a", T0.AddDays(4)));
        Assert.Equal(0, SignedReplayGuard.Parse("kaputt\n;\nx;kein-datum").Count);

        var big = new SignedReplayGuard();
        for (var i = 0; i < SignedReplayGuard.MaxEntries + 10; i++) big.Remember($"id{i}", T0.AddMinutes(i), T0);
        Assert.Equal(SignedReplayGuard.MaxEntries, big.Count);
        Assert.False(big.Seen("id0", T0));                               // die ältesten gehen zuerst
        Assert.True(big.Seen($"id{SignedReplayGuard.MaxEntries + 9}", T0));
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

    // Liste mit Feld min_mode (roher JSON-Wert; null = Feld fehlt) — Review M3.
    public static string ListWithMinMode(string? minModeJson, params KeyEntry[] keys)
    {
        var list = List(keys);
        return minModeJson is null ? list : list.Replace("\"keys\":[", $"\"min_mode\":{minModeJson},\"keys\":[");
    }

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
