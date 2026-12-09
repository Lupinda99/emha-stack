namespace Emha.Collector;

// Vertrauensanker des Selbstupdates (Masterplan Kap. 24, 96; Nutzerentscheidung 2026-09-23).
//
// PublicKeyPem: der öffentliche Teil des Schlüssels, mit dem agent/release/sign-release.mjs die
// Release-Manifeste signiert. Der private Teil liegt ausschließlich auf dem Arbeitsplatz des
// Betreibers (%USERPROFILE%\.emha\agent-update-signing.pem) — nie auf dem Server. Wer den Server
// übernimmt, kann damit kein Manifest fälschen.
//
// PinnedSignerSha256: SHA-256 (hex) über das Code-Signing-Zertifikat, mit dem EXE und MSI signiert
// werden. Ein Paket mit genau diesem Zertifikat gilt als echt, auch wenn Windows dem Aussteller
// nicht vertraut — so genügt ein selbst ausgestelltes Zertifikat (seit 2026-12-09, Pilotbetrieb),
// und auf den Kundenrechnern muss kein Stammzertifikat installiert werden. Der private Schlüssel
// liegt wie der Release-Schlüssel nur auf dem Arbeitsplatz des Betreibers (Zertifikatsspeicher
// „Eigene Zertifikate"), signiert wird mit agent/release/build-signed.ps1.
// Zertifikatswechsel: das neue Zertifikat hier ZUSÄTZLICH eintragen und diese Version noch mit dem
// alten signieren; erst die Version danach trägt die neue Signatur.
//
// ExpectedPublishers: Antragstellernamen (Subject) eines gekauften Code-Signing-Zertifikats, dem
// Windows vertraut. Leer, solange es keines gibt. Regeln: Core/AuthenticodeRules.cs.
internal static class UpdateKeys
{
    public const string PublicKeyPem = """
        -----BEGIN PUBLIC KEY-----
        MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEgeXz96gSLoBjfl+tBNZ/6cmJjWbZ
        EEzmU52nwau06NiZlNvSG7V5JT3bJWeXosehXzLyHR+1LWPHHuOIEI/BMw==
        -----END PUBLIC KEY-----
        """;

    public static readonly string[] PinnedSignerSha256 =
    {
        "f9ceaa3ef6977d7203c03eca1c3710f21b880292a62b2b03253801c9e8565a74",   // CN=EMHA Agent, O=emha.app — gültig bis 2036-12-09
    };

    public static readonly string[] ExpectedPublishers = Array.Empty<string>();
}
