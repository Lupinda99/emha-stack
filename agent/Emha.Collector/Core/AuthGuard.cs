using System.Security.Cryptography;
using System.Text;

namespace Emha.Collector.Core;

// Umgang mit einem abgelehnten Credential (Agent 2.7, Tiefen-Audit A8 P1-7/P1-8).
//
// Zwei Fälle, die bis 2.6 beide gleich endeten — der Agent fragte jede Minute weiter, für immer:
//
//   1. Der Server wurde aus einer Sicherung zurückgespielt, die älter ist als die letzte Rotation.
//      Er kennt dann das NEUE Credential nicht, wohl aber das vorherige. Deshalb behält der Agent
//      das vorherige 48 Stunden (so lange gilt es auch serverseitig nach einer Rotation) und
//      versucht es bei einem 401 genau einmal.
//   2. Das Credential ist wirklich ungültig (gesperrt, deinstalliert, Kunde gelöscht → 401/410).
//      Dann fragt der Agent nur noch einmal pro Stunde nach — nach der ERSTEN Ablehnung schon nach
//      fünf Minuten noch einmal, damit ein kurzer Aussetzer (Server mitten im Neustart, Rotation
//      im selben Augenblick) den Agenten nicht eine Stunde kostet. Wird das Credential ausgetauscht
//      (Wiederanlauf-Skript, erneute Registrierung), gilt die Sperre sofort nicht mehr.
internal sealed class AuthGuard
{
    public static readonly TimeSpan PreviousValidFor = TimeSpan.FromHours(48);
    public static readonly TimeSpan FirstRejectedPause = TimeSpan.FromMinutes(5);
    public static readonly TimeSpan RejectedPause = TimeSpan.FromHours(1);

    private readonly object _gate = new();
    private string _blockedFingerprint = "";
    private DateTime _blockedUntil = DateTime.MinValue;
    private string _fallbackTriedFor = "";
    private int _rejections;

    public int LastStatus { get; private set; }

    public static string Fingerprint(string credential) =>
        credential.Length == 0 ? "" : Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(credential)))[..16];

    // Darf mit diesem Credential gerade gesprochen werden?
    public bool MayAttempt(string credential, DateTime nowUtc)
    {
        lock (_gate)
        {
            var fp = Fingerprint(credential);
            if (fp != _blockedFingerprint) return true;   // anderes Credential → neue Lage
            return nowUtc >= _blockedUntil;
        }
    }

    public DateTime? BlockedUntil(string credential)
    {
        lock (_gate) return Fingerprint(credential) == _blockedFingerprint && _blockedUntil > DateTime.MinValue ? _blockedUntil : null;
    }

    // Einmal je abgelehntem Credential: ist ein vorheriges Credential da und jung genug?
    public bool ShouldTryPrevious(string current, DateTime? previousRetiredAtUtc, DateTime nowUtc)
    {
        if (previousRetiredAtUtc is not { } retired) return false;
        if (nowUtc - retired > PreviousValidFor || retired > nowUtc + TimeSpan.FromMinutes(5)) return false;
        lock (_gate)
        {
            var fp = Fingerprint(current);
            if (_fallbackTriedFor == fp) return false;
            _fallbackTriedFor = fp;
            return true;
        }
    }

    public void Rejected(string credential, int status, DateTime nowUtc)
    {
        lock (_gate)
        {
            var fp = Fingerprint(credential);
            _rejections = fp == _blockedFingerprint ? _rejections + 1 : 1;
            _blockedFingerprint = fp;
            _blockedUntil = nowUtc + (_rejections == 1 ? FirstRejectedPause : RejectedPause);
            LastStatus = status;
        }
    }

    public void Accepted(string credential)
    {
        lock (_gate)
        {
            if (_blockedFingerprint == Fingerprint(credential))
            {
                _blockedFingerprint = "";
                _blockedUntil = DateTime.MinValue;
                _rejections = 0;
            }
            _fallbackTriedFor = "";
            LastStatus = 0;
        }
    }

    // Ein Credential mit Zeitpunkt der Ablösung, als eine Zeile ("<iso>\n<credential>") — so liegt
    // es DPAPI-geschützt in credential.prev.bin (Config.cs).
    public static string PackPrevious(string credential, DateTime retiredAtUtc) => $"{retiredAtUtc:o}\n{credential}";

    public static (string Credential, DateTime RetiredAtUtc)? UnpackPrevious(string? packed)
    {
        if (string.IsNullOrEmpty(packed)) return null;
        var i = packed.IndexOf('\n');
        if (i <= 0 || i == packed.Length - 1) return null;
        if (!DateTime.TryParse(packed[..i], null, System.Globalization.DateTimeStyles.RoundtripKind, out var at)) return null;
        var cred = packed[(i + 1)..].Trim();
        return cred.Length == 0 ? null : (cred, at.ToUniversalTime());
    }
}
