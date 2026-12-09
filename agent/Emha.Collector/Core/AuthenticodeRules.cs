namespace Emha.Collector.Core;

// Urteil über die Authenticode-Signatur eines Installationspakets (Updater.VerifyAuthenticode).
//
// Zwei Wege zu einem „in Ordnung“:
//
//   1. Angeheftetes Zertifikat (UpdateKeys.PinnedSignerSha256): das Paket ist unverändert und mit
//      genau diesem Zertifikat signiert. Ob Windows dem Aussteller vertraut, spielt dann keine
//      Rolle — so genügt ein selbst ausgestelltes Zertifikat, ohne dass auf dem Kundenrechner ein
//      Stammzertifikat installiert werden müsste. Windows meldet für ein solches Paket
//      CERT_E_UNTRUSTEDROOT; ein verändertes Paket meldet TRUST_E_BAD_DIGEST und kommt nie hier an
//      (am 2026-12-09 mit EXE und MSI nachgestellt, je drei veränderte Stellen).
//   2. Vertrauenswürdige Stelle: Windows vertraut der Kette. Ist ein Herausgeber eingetragen
//      (UpdateKeys.ExpectedPublishers), muss er im Antragsteller stehen.
//
// Sobald ein Zertifikat angeheftet oder ein Herausgeber eingetragen ist, genügt „irgendeine gültige
// Signatur“ nicht mehr: sonst ließe sich dem Agenten das ordentlich signierte Paket eines fremden
// Herstellers als Rückfallpaket unterschieben.
internal static class AuthenticodeRules
{
    public const uint Trusted = 0;
    public const uint UntrustedRoot = 0x800B0109;

    // Leer = in Ordnung, sonst der Grund. signerSha256: SHA-256 über das Zertifikat, mit dem Windows
    // die Signatur tatsächlich geprüft hat (hex), leer wenn keines ermittelt wurde.
    public static string Judge(uint result, string signerSha256, string signerSubject,
        IReadOnlyCollection<string> pinned, IReadOnlyCollection<string> publishers)
    {
        if (result != Trusted && result != UntrustedRoot) return Reason(result);

        var isPinned = signerSha256.Length > 0
            && pinned.Any(p => string.Equals(p, signerSha256, StringComparison.OrdinalIgnoreCase));
        if (isPinned) return "";
        if (result == UntrustedRoot) return Reason(result);

        if (publishers.Count > 0)
        {
            return signerSubject.Length > 0 && publishers.Any(p => signerSubject.Contains(p, StringComparison.OrdinalIgnoreCase))
                ? ""
                : $"Signiert von „{signerSubject}“, erwartet wird der Herausgeber dieses Agenten";
        }
        return pinned.Count > 0
            ? $"Signiert von „{signerSubject}“, erwartet wird das Zertifikat dieses Agenten"
            : "";
    }

    private static string Reason(uint result) => result switch
    {
        0x800B0100 => "Paket ist nicht signiert (Authenticode)",
        UntrustedRoot => "Signatur stammt weder vom Zertifikat dieses Agenten noch von einer vertrauenswürdigen Stelle",
        0x80096010 => "Signatur ungültig — Paket verändert",
        0x800B0003 => "Paket ist kein prüfbares Windows-Installationspaket",
        _ => $"Authenticode-Prüfung fehlgeschlagen (0x{result:X8})",
    };
}
