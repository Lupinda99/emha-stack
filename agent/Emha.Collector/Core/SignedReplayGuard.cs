using System.Globalization;
using System.Text;

namespace Emha.Collector.Core;

// Schutz gegen das erneute Einspielen schon ausgeführter signierter Befehle (Agent 2.8).
//
// Die Befehlshistorie (commands.json) kennt nur die letzten 1000 IDs, und die Uhr für die
// Gültigkeitsprüfung kommt vom Server (ClockSync, höchstens ±SignatureMaxSkew). Ein übernommener
// Server könnte sonst einen alten, echt signierten Befehl erneut zustellen, sobald seine ID aus der
// Historie gefallen ist. Deshalb merkt sich der Agent jede ausgeführte signierte Befehls-ID, bis
// ihre Signatur nach der EIGENEN Uhr sicher vorbei ist: expires_at + Toleranz + zweimal die größte
// erlaubte Verschiebung (einmal vor, einmal zurück).
internal sealed class SignedReplayGuard
{
    public const int MaxEntries = 5000;

    private readonly object _gate = new();
    private readonly Dictionary<string, DateTime> _keepUntil = new(StringComparer.OrdinalIgnoreCase);

    public static DateTime KeepUntil(DateTime expiresAtUtc) =>
        expiresAtUtc + CommandSignature.ClockTolerance + ClockSync.SignatureMaxSkew + ClockSync.SignatureMaxSkew;

    public int Count { get { lock (_gate) return _keepUntil.Count; } }

    public bool Seen(string id, DateTime localUtc)
    {
        lock (_gate) return _keepUntil.TryGetValue(id, out var until) && localUtc <= until;
    }

    public void Remember(string id, DateTime expiresAtUtc, DateTime localUtc)
    {
        lock (_gate)
        {
            Prune(localUtc);
            _keepUntil[id] = KeepUntil(expiresAtUtc);
            // Deckel: die ältesten zuerst (kommt bei Fenstern bis 7 Tage praktisch nicht vor).
            if (_keepUntil.Count > MaxEntries)
            {
                foreach (var old in _keepUntil.OrderBy(p => p.Value).Take(_keepUntil.Count - MaxEntries).Select(p => p.Key).ToList())
                    _keepUntil.Remove(old);
            }
        }
    }

    private void Prune(DateTime localUtc)
    {
        foreach (var gone in _keepUntil.Where(p => p.Value < localUtc).Select(p => p.Key).ToList()) _keepUntil.Remove(gone);
    }

    // Eine Zeile je ID: "<id>;<keepUntil ISO>".
    public string Serialize()
    {
        lock (_gate)
        {
            var sb = new StringBuilder();
            foreach (var (id, until) in _keepUntil) sb.Append(id).Append(';').Append(until.ToString("o", CultureInfo.InvariantCulture)).Append('\n');
            return sb.ToString();
        }
    }

    public static SignedReplayGuard Parse(string? text)
    {
        var g = new SignedReplayGuard();
        foreach (var line in (text ?? "").Split('\n'))
        {
            var parts = line.Trim().Split(';');
            if (parts.Length != 2 || parts[0].Length is 0 or > 80) continue;
            if (!DateTime.TryParse(parts[1], CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var until)) continue;
            g._keepUntil[parts[0]] = until.ToUniversalTime();
            if (g._keepUntil.Count >= MaxEntries) break;
        }
        return g;
    }
}
