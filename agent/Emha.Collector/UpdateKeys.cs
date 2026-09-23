namespace Emha.Collector;

// Vertrauensanker des Selbstupdates (Masterplan Kap. 24, 96; Nutzerentscheidung 2026-09-23).
//
// PublicKeyPem: der öffentliche Teil des Schlüssels, mit dem agent/release/sign-release.mjs die
// Release-Manifeste signiert. Der private Teil liegt ausschließlich auf dem Arbeitsplatz des
// Betreibers (%USERPROFILE%\.emha\agent-update-signing.pem) — nie auf dem Server. Wer den Server
// übernimmt, kann damit kein Manifest fälschen.
//
// ExpectedPublishers: Antragstellernamen (Subject) des Code-Signing-Zertifikats, das die MSI
// tragen muss. PLATZHALTER — leer, bis das Zertifikat ausgestellt ist; bis dahin genügt jede
// gültige Authenticode-Signatur einer vertrauenswürdigen Stelle. Sobald das Zertifikat da ist, den
// Subject hier eintragen, damit nur noch EMHA-signierte Pakete durchgehen.
internal static class UpdateKeys
{
    public const string PublicKeyPem = """
        -----BEGIN PUBLIC KEY-----
        MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEgeXz96gSLoBjfl+tBNZ/6cmJjWbZ
        EEzmU52nwau06NiZlNvSG7V5JT3bJWeXosehXzLyHR+1LWPHHuOIEI/BMw==
        -----END PUBLIC KEY-----
        """;

    public static readonly string[] ExpectedPublishers = Array.Empty<string>();
}
