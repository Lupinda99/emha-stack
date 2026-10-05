using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Emha.Collector.Core;

// Vertrauensliste der Signierschlüssel (Agent 2.8, Signaturformat v1 §1).
//
// Welche Technikerschlüssel Befehle signieren dürfen, sagt NICHT der Server, sondern diese Liste —
// signiert mit dem Offline-Schlüssel der Release-Signatur (UpdateKeys.PublicKeyPem; privater Teil
// nur auf dem Arbeitsplatz des Betreibers). Ein übernommener Server kann sie ausliefern, aber nicht
// verändern: kein eigener Schlüssel kommt hinein, kein widerrufener wieder heraus.
//
//   { "trustlist": { "v":1, "rp_id":"…", "generated_at":"…", "keys":[…] }, "sig":"<base64 DER>", "signed_at":"…" }
//
// sig = ECDSA P-256 über SHA-256(kanonisches JSON von trustlist). signed_at steht außerhalb der
// Signatur und wird nur angezeigt.
//
// Zusätzlich zum Format (Agent-Seite): eine Liste, deren generated_at ÄLTER ist als die schon
// angenommene, wird abgelehnt. Sonst könnte ein übernommener Server eine alte, gültig signierte
// Liste zurückspielen, in der ein inzwischen widerrufener (gestohlener) Schlüssel noch aktiv ist.
// Ebenso eine, deren generated_at mehr als 10 min in der Zukunft liegt (Review N4): sie ließe jede
// spätere, echte Liste als „älter“ scheitern — ein Widerruf käme nicht mehr an. Und eine mit GLEICHEM
// Stand, aber anderem Inhalt (Review M3): zwischen zwei solchen könnte der Server hin und her schalten.
//
// min_mode (Review M3, optional): signierter Mindestmodus off|warn|enforce. Fehlt das Feld, gilt „off“;
// jeder andere Wert macht die Liste ungültig. Der wirksame Signaturmodus ist der strengere von Richtlinie
// und min_mode (SignaturePolicy.EffectiveMode) — den Mindestmodus kann ein übernommener Server nicht
// senken, weil er mitsigniert ist.
internal sealed class TrustList
{
    public static readonly string[] MinModes = { "off", "warn", "enforce" };

    public int V { get; }
    public string RpId { get; }
    public DateTime GeneratedAtUtc { get; }
    public IReadOnlyList<TrustKey> Keys { get; }
    public string SignedAt { get; }
    public string MinMode { get; }
    // Das signierte kanonische JSON von trustlist — zum Vergleich zweier Listen mit gleichem Stand.
    internal string Canonical { get; }

    private TrustList(int v, string rpId, DateTime generatedAtUtc, IReadOnlyList<TrustKey> keys, string signedAt, string minMode, string canonical)
    {
        V = v;
        RpId = rpId;
        GeneratedAtUtc = generatedAtUtc;
        Keys = keys;
        SignedAt = signedAt;
        MinMode = minMode;
        Canonical = canonical;
    }

    public int ActiveCount => Keys.Count(k => k.RevokedAt is null);

    // Schlüssel zur kid (Schreibweise egal: base64 oder base64url, mit oder ohne Auffüllung).
    public TrustKey? Find(string? kid)
    {
        var id = B64.NormalizeId(kid);
        return id.Length == 0 ? null : Keys.FirstOrDefault(k => k.Kid == id);
    }

    public sealed record VerifyResult(TrustList? List, string Error)
    {
        public bool Ok => List is not null;
    }

    // Prüft die signierte Liste gegen den Release-Schlüssel und liest sie streng. Jede Abweichung →
    // Fehler; die aufrufende Stelle behält dann die bisherige Liste.
    public static VerifyResult Verify(string signedJson, string releasePublicKeyPem)
    {
        if (string.IsNullOrWhiteSpace(signedJson)) return Fail("leer");
        if (signedJson.Length > 512 * 1024) return Fail("zu groß");
        try
        {
            using var doc = JsonDocument.Parse(signedJson);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return Fail("kein JSON-Objekt");
            if (!root.TryGetProperty("trustlist", out var list) || list.ValueKind != JsonValueKind.Object) return Fail("Feld trustlist fehlt");
            if (!root.TryGetProperty("sig", out var sigEl) || sigEl.ValueKind != JsonValueKind.String) return Fail("Feld sig fehlt");
            var sig = B64.Decode(sigEl.GetString(), 256);
            if (sig is null) return Fail("sig ist kein Base64");

            string canonical;
            try { canonical = CanonicalJson.Serialize(list); }
            catch (FormatException ex) { return Fail($"trustlist nicht kanonisierbar ({ex.Message})"); }

            if (!VerifyRelease(Encoding.UTF8.GetBytes(canonical), sig, releasePublicKeyPem))
                return Fail("Signatur passt nicht zum Release-Schlüssel");

            var signedAt = root.TryGetProperty("signed_at", out var sa) && sa.ValueKind == JsonValueKind.String ? sa.GetString() ?? "" : "";
            return Parse(list, signedAt, canonical);
        }
        catch (JsonException ex)
        {
            return Fail($"kein gültiges JSON ({ex.Message})");
        }
    }

    // ECDSA P-256 / SHA-256. Format §1 sagt DER; IEEE P1363 (r‖s, 64 Byte — so signiert
    // sign-release.mjs die Manifeste) wird hilfsweise angenommen. Beides ist dieselbe Signatur in
    // anderer Verpackung, die Prüfung ist gleich streng.
    private static bool VerifyRelease(byte[] data, byte[] sig, string pem)
    {
        try
        {
            using var ecdsa = ECDsa.Create();
            ecdsa.ImportFromPem(pem);
            if (ecdsa.VerifyData(data, sig, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence)) return true;
            return sig.Length == 64 && ecdsa.VerifyData(data, sig, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        }
        catch (CryptographicException)
        {
            return false;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    private static VerifyResult Parse(JsonElement list, string signedAt, string canonical)
    {
        if (!list.TryGetProperty("v", out var v) || v.ValueKind != JsonValueKind.Number || !v.TryGetInt32(out var version) || version != 1)
            return Fail("Version (v) ist nicht 1");
        var rpId = Str(list, "rp_id").Trim();
        if (!IsHostName(rpId)) return Fail("rp_id fehlt oder ist kein Hostname");
        if (!TryTime(Str(list, "generated_at"), out var generated)) return Fail("generated_at fehlt oder ist kein Zeitpunkt");
        var minMode = "off";
        if (list.TryGetProperty("min_mode", out var mm))
        {
            var s = mm.ValueKind == JsonValueKind.String ? mm.GetString() : null;
            if (s is null || !MinModes.Contains(s, StringComparer.Ordinal)) return Fail("min_mode ist weder off, warn noch enforce");
            minMode = s;
        }
        if (!list.TryGetProperty("keys", out var keysEl) || keysEl.ValueKind != JsonValueKind.Array) return Fail("keys fehlt");

        var keys = new List<TrustKey>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var index = 0;
        foreach (var k in keysEl.EnumerateArray())
        {
            index++;
            if (k.ValueKind != JsonValueKind.Object) return Fail($"Schlüssel {index} ist kein Objekt");
            var kid = B64.NormalizeId(Str(k, "kid"));
            if (kid.Length == 0) return Fail($"Schlüssel {index}: kid fehlt oder ist kein base64url");
            if (!seen.Add(kid)) return Fail($"Schlüssel {index}: kid doppelt");
            // Andere Verfahren kennt Format v1 nicht; so ein Eintrag kann nichts prüfen und gilt als
            // nicht vorhanden (unknown_key), statt die ganze Liste zu verwerfen.
            if (!string.Equals(Str(k, "alg"), "ES256", StringComparison.Ordinal)) continue;
            var spki = B64.Decode(Str(k, "spki"), 1024);
            if (spki is null || !IsP256(spki)) return Fail($"Schlüssel {index}: spki ist kein P-256-Schlüssel");
            DateTime? revoked = null;
            if (k.TryGetProperty("revoked_at", out var r) && r.ValueKind != JsonValueKind.Null)
            {
                // Ein Eintrag, der irgendetwas außer null trägt, gilt als widerrufen — auch wenn der
                // Zeitpunkt nicht lesbar ist. Im Zweifel nie „aktiv".
                revoked = r.ValueKind == JsonValueKind.String && TryTime(r.GetString(), out var rt) ? rt : DateTime.MinValue;
            }
            keys.Add(new TrustKey(kid, Str(k, "user"), Str(k, "name"), spki, revoked));
        }
        return new VerifyResult(new TrustList(version, rpId.ToLowerInvariant(), generated, keys, signedAt, minMode, canonical), "");
    }

    private static bool IsP256(byte[] spki)
    {
        try
        {
            using var ecdsa = ECDsa.Create();
            ecdsa.ImportSubjectPublicKeyInfo(spki, out var read);
            if (read != spki.Length) return false;
            var p = ecdsa.ExportParameters(false);
            return p.Curve.Oid?.Value == "1.2.840.10045.3.1.7" || string.Equals(p.Curve.Oid?.FriendlyName, "nistP256", StringComparison.OrdinalIgnoreCase)
                || string.Equals(p.Curve.Oid?.FriendlyName, "ECDSA_P256", StringComparison.OrdinalIgnoreCase);
        }
        catch (CryptographicException)
        {
            return false;
        }
    }

    internal static bool IsHostName(string host) =>
        host.Length is > 0 and <= 253 && System.Text.RegularExpressions.Regex.IsMatch(host,
            "^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$");

    // Zeitpunkte nur in der ISO-8601-Form, die auch der Server annimmt (doku/lib/webauthn-verify.js
    // ISO_RE, Review Welle H N2): JJJJ-MM-TT, T oder Leerzeichen, hh:mm[:ss[.Bruch bis 9 Stellen]], dann
    // Z, ±hh:mm, ±hhmm oder nichts (= UTC). Bis 2.8 nahm DateTime.TryParse jede Form an („05.10.2026",
    // „Oct 5 2026" …). Strenger als der Server: einen ungültigen Kalendertag (30.02.) oder 24:00 lehnt der
    // Agent ab, statt ihn wie V8 weiterzurechnen — der Server schreibt ohnehin nur toISOString().
    private static readonly System.Text.RegularExpressions.Regex IsoTime = new(
        "^([0-9]{4})-([0-9]{2})-([0-9]{2})[Tt ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\\.([0-9]{1,9}))?)?([Zz]|[+-][0-9]{2}:?[0-9]{2})?\\z",
        System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    internal static bool TryTime(string? text, out DateTime utc)
    {
        utc = default;
        if (string.IsNullOrWhiteSpace(text) || text.Length > 40) return false;
        var m = IsoTime.Match(text.Trim());
        if (!m.Success) return false;
        static int N(System.Text.RegularExpressions.Group g) => g.Success ? int.Parse(g.Value, NumberStyles.None, CultureInfo.InvariantCulture) : 0;
        try
        {
            var t = new DateTime(N(m.Groups[1]), N(m.Groups[2]), N(m.Groups[3]), N(m.Groups[4]), N(m.Groups[5]), N(m.Groups[6]), DateTimeKind.Utc);
            if (m.Groups[7].Success)
                t = t.AddTicks(long.Parse(m.Groups[7].Value.PadRight(7, '0')[..7], NumberStyles.None, CultureInfo.InvariantCulture));
            var zone = m.Groups[8].Value;
            if (zone.Length > 1)
            {
                var digits = zone[1..].Replace(":", "", StringComparison.Ordinal);
                var hours = int.Parse(digits[..2], NumberStyles.None, CultureInfo.InvariantCulture);
                var minutes = int.Parse(digits[2..], NumberStyles.None, CultureInfo.InvariantCulture);
                if (hours > 23 || minutes > 59) return false;
                var offset = new TimeSpan(hours, minutes, 0);
                t = zone[0] == '+' ? t - offset : t + offset;
            }
            utc = t;
            return true;
        }
        catch (ArgumentOutOfRangeException)
        {
            return false;
        }
    }

    private static string Str(JsonElement o, string name) =>
        o.ValueKind == JsonValueKind.Object && o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";

    private static VerifyResult Fail(string error) => new(null, error);
}

internal sealed record TrustKey(string Kid, string User, string Name, byte[] Spki, DateTime? RevokedAt)
{
    public bool Active => RevokedAt is null;

    // Für Protokoll und Ergebnis: die ersten acht Zeichen der kid — genug zum Wiederfinden, kein
    // Schlüsselmaterial.
    public static string Short(string kid) => kid.Length > 8 ? kid[..8] : kid;
}

// Zwischenspeicher der zuletzt angenommenen Liste auf der Platte (Datenordner, nur SYSTEM und
// Administratoren) samt ETag. Plattformneutral: liest und schreibt nur Dateien in einem Ordner.
internal sealed class TrustListStore
{
    public const string FileName = "trustlist.signed.json";
    public const string EtagFileName = "trustlist.etag";

    private readonly string _dir;
    private readonly string _pem;
    private readonly object _gate = new();
    private TrustList? _current;
    private string _etag = "";

    public TrustListStore(string dir, string releasePublicKeyPem)
    {
        _dir = dir;
        _pem = releasePublicKeyPem;
    }

    public TrustList? Current { get { lock (_gate) return _current; } }
    public string Etag { get { lock (_gate) return _etag; } }

    // Beim Start: gespeicherte Liste erneut prüfen (nie blind übernehmen). Liefert eine Meldung fürs
    // Protokoll.
    public string Load()
    {
        try
        {
            var file = Path.Combine(_dir, FileName);
            if (!File.Exists(file)) return "keine gespeicherte Vertrauensliste";
            var r = TrustList.Verify(File.ReadAllText(file, Encoding.UTF8), _pem);
            if (!r.Ok) return $"gespeicherte Vertrauensliste verworfen: {r.Error}";
            var etagFile = Path.Combine(_dir, EtagFileName);
            lock (_gate)
            {
                _current = r.List;
                _etag = File.Exists(etagFile) ? File.ReadAllText(etagFile).Trim() : "";
            }
            return $"Vertrauensliste geladen ({r.List!.ActiveCount} aktive Schlüssel, Mindestmodus {r.List.MinMode}, Stand {r.List.GeneratedAtUtc:yyyy-MM-dd HH:mm} UTC)";
        }
        catch (Exception ex)
        {
            return $"gespeicherte Vertrauensliste nicht lesbar: {ex.Message}";
        }
    }

    public enum Outcome { Accepted, Unchanged, Rejected }

    // Höchstens so weit darf der Stand einer Liste vor der Uhr liegen (Review N4; doku: TRUST_FUTURE_MS).
    public static readonly TimeSpan FutureTolerance = TimeSpan.FromMinutes(10);

    // Neue Antwort des Servers. Nur eine gültige, nicht ältere und nicht in der Zukunft liegende Liste
    // ersetzt die bisherige. nowUtc: Uhr für die Zukunftsprüfung (Signing.cs: Serverzeit, höchstens ±24 h
    // verschoben — wie für Signaturen).
    public (Outcome Outcome, string Message) Offer(string signedJson, string etag, DateTime nowUtc)
    {
        var r = TrustList.Verify(signedJson, _pem);
        if (!r.Ok) return (Outcome.Rejected, $"Vertrauensliste abgelehnt: {r.Error} — die bisherige gilt weiter");
        var list = r.List!;
        if (list.GeneratedAtUtc > nowUtc + FutureTolerance)
            return (Outcome.Rejected, $"Vertrauensliste abgelehnt: Stand {list.GeneratedAtUtc:yyyy-MM-dd HH:mm} liegt in der Zukunft (Uhr {nowUtc:yyyy-MM-dd HH:mm} UTC) — die bisherige gilt weiter");
        lock (_gate)
        {
            if (_current is { } cur)
            {
                if (list.GeneratedAtUtc < cur.GeneratedAtUtc)
                    return (Outcome.Rejected, $"Vertrauensliste abgelehnt: Stand {list.GeneratedAtUtc:yyyy-MM-dd HH:mm} ist älter als der angenommene ({cur.GeneratedAtUtc:yyyy-MM-dd HH:mm}) — Rückspielen einer alten Liste");
                if (list.GeneratedAtUtc == cur.GeneratedAtUtc)
                {
                    // Gleicher Stand, anderer Inhalt (Review M3): zwischen zwei solchen Listen könnte ein übernommener
                    // Server hin und her schalten (Widerruf zurücknehmen, Mindestmodus senken). Jeder Export hat einen
                    // eigenen Stand — dieselbe Liste mit neuer Signatur ist „unverändert“, alles andere abgelehnt.
                    if (!string.Equals(list.Canonical, cur.Canonical, StringComparison.Ordinal))
                        return (Outcome.Rejected, $"Vertrauensliste abgelehnt: gleicher Stand ({cur.GeneratedAtUtc:yyyy-MM-dd HH:mm}) wie die angenommene, aber anderer Inhalt — die bisherige gilt weiter");
                    _etag = SafeEtag(etag);
                    TryWrite(EtagFileName, _etag);
                    return (Outcome.Unchanged, "");
                }
            }
            _current = list;
            _etag = SafeEtag(etag);
        }
        TryWrite(FileName, signedJson);
        TryWrite(EtagFileName, SafeEtag(etag));
        return (Outcome.Accepted, $"Vertrauensliste übernommen: {list.ActiveCount} aktive von {list.Keys.Count} Schlüsseln, Mindestmodus {list.MinMode}, Stand {list.GeneratedAtUtc:yyyy-MM-dd HH:mm} UTC");
    }

    // ETag kommt vom Server und geht als Kopfzeile zurück: nur druckbares ASCII, begrenzt.
    internal static string SafeEtag(string? etag)
    {
        var e = (etag ?? "").Trim();
        if (e.Length == 0 || e.Length > 200) return "";
        return e.All(c => c is >= ' ' and <= '~') ? e : "";
    }

    private void TryWrite(string name, string content)
    {
        try
        {
            Directory.CreateDirectory(_dir);
            var file = Path.Combine(_dir, name);
            var tmp = file + ".tmp";
            File.WriteAllText(tmp, content, new UTF8Encoding(false));
            File.Move(tmp, file, overwrite: true);
        }
        catch
        {
            // Nur der Zwischenspeicher: die angenommene Liste gilt im Speicher trotzdem.
        }
    }
}
