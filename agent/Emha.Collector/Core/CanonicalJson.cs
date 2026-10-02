using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Emha.Collector.Core;

// Kanonisches JSON nach Signaturformat v1 §1/§2 (Agent 2.8): Schlüssel rekursiv sortiert, keine
// Leerzeichen, UTF-8 — und zwar so, wie der Server es in JavaScript rechnet:
//
//   canon(v) = Objekt: "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canon(v[k])) + "}"
//              Liste:  "[" + v.map(canon) + "]"
//              sonst:  JSON.stringify(v)
//
// Drei Stellen, an denen eine naive Umsetzung vom Server abweicht und jede Signatur scheitern ließe:
//   - Sortierung nach UTF-16-Codeeinheiten (JS sort()), nicht nach Kultur und nicht nach Codepunkt:
//     "B" vor "a", ein Emoji (Surrogat 0xD83D) vor U+FFFF. string.CompareOrdinal tut genau das.
//   - Zeichenketten wie JSON.stringify: nur " \ und Steuerzeichen < 0x20 werden maskiert (\b \f \n
//     \r \t, sonst \u00xx klein), alles andere bleibt roh — Umlaute, U+2028, Emoji, auch "/".
//   - Zahlen wie Number.prototype.toString: 1.0 → 1, 1e2 → 100, 1e21 → 1e+21, -0 → 0, große ganze
//     Zahlen mit der Genauigkeit eines double (JSON.parse liefert nichts anderes).
//
// Strenger als der Server, mit Absicht: doppelte Schlüssel, nicht endliche Zahlen und Zeichenketten
// mit einzelnen Surrogaten werfen eine FormatException. Eine Nutzlast, bei der zwei Parser
// Verschiedenes lesen könnten, wird nicht geprüft, sondern abgelehnt.
internal static class CanonicalJson
{
    private static readonly JsonDocumentOptions Options = new()
    {
        AllowTrailingCommas = false,
        CommentHandling = JsonCommentHandling.Disallow,
        MaxDepth = 64,
    };

    public static string Serialize(JsonElement element)
    {
        var sb = new StringBuilder();
        Write(sb, element);
        return sb.ToString();
    }

    // Wirft FormatException bei ungültigem oder mehrdeutigem JSON.
    public static string Canonicalize(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json, Options);
            return Serialize(doc.RootElement);
        }
        catch (JsonException ex)
        {
            throw new FormatException($"kein gültiges JSON: {ex.Message}", ex);
        }
    }

    public static bool IsCanonical(string json)
    {
        try { return string.Equals(Canonicalize(json), json, StringComparison.Ordinal); }
        catch (FormatException) { return false; }
    }

    public static string Sha256Hex(string text) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    public static string Sha256Hex(JsonElement element) => Sha256Hex(Serialize(element));

    private static void Write(StringBuilder sb, JsonElement e)
    {
        switch (e.ValueKind)
        {
            case JsonValueKind.Object:
            {
                var props = new List<(string Name, JsonElement Value)>();
                var seen = new HashSet<string>(StringComparer.Ordinal);
                foreach (var p in e.EnumerateObject())
                {
                    if (!seen.Add(p.Name)) throw new FormatException($"doppelter Schlüssel „{Shorten(p.Name)}“");
                    props.Add((p.Name, p.Value));
                }
                props.Sort((a, b) => string.CompareOrdinal(a.Name, b.Name));
                sb.Append('{');
                for (var i = 0; i < props.Count; i++)
                {
                    if (i > 0) sb.Append(',');
                    WriteString(sb, props[i].Name);
                    sb.Append(':');
                    Write(sb, props[i].Value);
                }
                sb.Append('}');
                break;
            }
            case JsonValueKind.Array:
            {
                sb.Append('[');
                var first = true;
                foreach (var item in e.EnumerateArray())
                {
                    if (!first) sb.Append(',');
                    first = false;
                    Write(sb, item);
                }
                sb.Append(']');
                break;
            }
            case JsonValueKind.String:
                string s;
                try { s = e.GetString() ?? ""; }
                catch (InvalidOperationException ex) { throw new FormatException("Zeichenkette mit ungültigem UTF-16", ex); }
                WriteString(sb, s);
                break;
            case JsonValueKind.Number:
                sb.Append(FormatNumber(e.GetRawText()));
                break;
            case JsonValueKind.True:
                sb.Append("true");
                break;
            case JsonValueKind.False:
                sb.Append("false");
                break;
            case JsonValueKind.Null:
                sb.Append("null");
                break;
            default:
                throw new FormatException($"unerwarteter JSON-Wert {e.ValueKind}");
        }
    }

    // JSON.stringify für Zeichenketten (ECMA-262 QuoteJSONString).
    internal static void WriteString(StringBuilder sb, string s)
    {
        sb.Append('"');
        for (var i = 0; i < s.Length; i++)
        {
            var c = s[i];
            switch (c)
            {
                case '"': sb.Append("\\\""); continue;
                case '\\': sb.Append("\\\\"); continue;
                case '\b': sb.Append("\\b"); continue;
                case '\f': sb.Append("\\f"); continue;
                case '\n': sb.Append("\\n"); continue;
                case '\r': sb.Append("\\r"); continue;
                case '\t': sb.Append("\\t"); continue;
            }
            if (c < 0x20)
            {
                sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
            }
            else if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]))
            {
                sb.Append(c).Append(s[i + 1]);
                i++;
            }
            else if (char.IsSurrogate(c))
            {
                // Einzelnes Surrogat: JSON.stringify schriebe \udxxx. Bis hierher kommt es nicht —
                // System.Text.Json lehnt solche Zeichenketten schon beim Lesen ab —, aber falls doch,
                // ist die Ausgabe wenigstens dieselbe wie beim Server.
                sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
            }
            else
            {
                sb.Append(c);
            }
        }
        sb.Append('"');
    }

    // Number::toString (ECMA-262 6.1.6.1.20) über die kürzeste rundreisefähige Darstellung von .NET.
    internal static string FormatNumber(string raw)
    {
        if (!double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) || !double.IsFinite(d))
            throw new FormatException($"Zahl nicht darstellbar: {Shorten(raw)}");
        return FormatNumber(d);
    }

    internal static string FormatNumber(double d)
    {
        if (!double.IsFinite(d)) throw new FormatException("Zahl nicht endlich");
        if (d == 0) return "0";   // auch -0
        var negative = d < 0;
        var r = Math.Abs(d).ToString("R", CultureInfo.InvariantCulture);

        // In Ziffernfolge und Exponent zerlegen: Wert = 0.d1d2…dk × 10^n
        var exp = 0;
        var ePos = r.IndexOfAny(new[] { 'E', 'e' });
        var mantissa = r;
        if (ePos >= 0)
        {
            exp = int.Parse(r[(ePos + 1)..], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
            mantissa = r[..ePos];
        }
        var dot = mantissa.IndexOf('.');
        var intPart = dot >= 0 ? mantissa[..dot] : mantissa;
        var fracPart = dot >= 0 ? mantissa[(dot + 1)..] : "";
        var digits = (intPart + fracPart).TrimStart('0');
        var leadingZeros = (intPart + fracPart).Length - digits.Length;
        var n = intPart.Length - leadingZeros + exp;
        digits = digits.TrimEnd('0');
        if (digits.Length == 0) return "0";
        var k = digits.Length;

        string text;
        if (k <= n && n <= 21) text = digits + new string('0', n - k);
        else if (0 < n && n <= 21) text = digits[..n] + "." + digits[n..];
        else if (-6 < n && n <= 0) text = "0." + new string('0', -n) + digits;
        else
        {
            var e = n - 1;
            var sign = e >= 0 ? "+" : "-";
            text = (k == 1 ? digits : digits[..1] + "." + digits[1..]) + "e" + sign + Math.Abs(e).ToString(CultureInfo.InvariantCulture);
        }
        return negative ? "-" + text : text;
    }

    private static string Shorten(string s) => s.Length <= 40 ? s : s[..40] + "…";
}

// Base64 und Base64url (RFC 4648 §4/§5) — WebAuthn liefert base64url ohne Auffüllung, die
// Vertrauensliste Standard-Base64. Gelesen wird beides, geschrieben base64url ohne Auffüllung.
internal static class B64
{
    public static byte[]? Decode(string? text, int maxBytes = 64 * 1024)
    {
        if (string.IsNullOrEmpty(text) || text.Length > maxBytes * 4 / 3 + 4) return null;
        var s = text.Trim().Replace('-', '+').Replace('_', '/');
        if (s.Contains('=')) s = s.TrimEnd('=');
        foreach (var c in s)
        {
            if (!(c is >= 'A' and <= 'Z' or >= 'a' and <= 'z' or >= '0' and <= '9' or '+' or '/')) return null;
        }
        if (s.Length % 4 == 1) return null;
        s = s.PadRight(s.Length + (4 - s.Length % 4) % 4, '=');
        try { return Convert.FromBase64String(s); }
        catch (FormatException) { return null; }
    }

    public static string Url(byte[] data) =>
        Convert.ToBase64String(data).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    // Einheitliche Schreibweise einer Kennung (kid): base64url ohne Auffüllung, oder "" wenn ungültig.
    public static string NormalizeId(string? text, int maxBytes = 1024)
    {
        var bytes = Decode(text, maxBytes);
        return bytes is { Length: > 0 } ? Url(bytes) : "";
    }
}
