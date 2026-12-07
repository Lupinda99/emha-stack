using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

// Agent 2.9, Abgleich Nr. 15: Zertifikatsspeicher und Auswahl der Probe local_cert_expiry.
// Speicherliste gleich mit doku rmm/command-state.js CERT_STORES (agent29-certs-net.test.js prüft die Parität).
public sealed class CertRulesTests
{
    [Theory]
    [InlineData(@"LocalMachine\My", "My")]
    [InlineData(@"LocalMachine\Root", "Root")]
    [InlineData(@"LocalMachine\CA", "CA")]
    [InlineData(@"LocalMachine\WebHosting", "WebHosting")]
    [InlineData(@"CurrentUser\My", null)]
    [InlineData(@"LocalMachine\Disallowed", null)]
    [InlineData(@"localmachine\my", null)]
    [InlineData("My", null)]
    [InlineData("", null)]
    public void Only_listed_stores(string store, string? name) => Assert.Equal(name, CertRules.StoreName(store));

    private static readonly DateTime Now = new(2026, 12, 7, 0, 0, 0, DateTimeKind.Utc);
    private static CertRules.Cert C(string subject, int days, params string[] dns) =>
        new(subject, subject.Replace("CN=", ""), Now.AddDays(days), dns);

    [Fact]
    public void Renewed_certificate_hides_its_predecessor()
    {
        var (e, n) = CertRules.Earliest(new[] { C("CN=mail.firma.de", -10), C("CN=mail.firma.de", 80), C("CN=intranet", 30) }, "");
        Assert.Equal(2, n);
        Assert.Equal("CN=intranet", e!.Subject);
    }

    [Fact]
    public void Filter_matches_subject_or_dns_name_case_insensitive()
    {
        var certs = new[] { C("CN=srv01", 5, "remote.firma.de"), C("CN=mail.firma.de", 40), C("CN=other", 2) };
        var (e, n) = CertRules.Earliest(certs, "REMOTE.firma");
        Assert.Equal(1, n);
        Assert.Equal("CN=srv01", e!.Subject);
        (e, n) = CertRules.Earliest(certs, "firma.de");
        Assert.Equal(2, n);
        Assert.Equal("CN=srv01", e!.Subject);
    }

    [Fact]
    public void Nothing_matching_gives_no_certificate()
    {
        var (e, n) = CertRules.Earliest(new[] { C("CN=a", 5) }, "zzz");
        Assert.Null(e);
        Assert.Equal(0, n);
        (e, n) = CertRules.Earliest(Array.Empty<CertRules.Cert>(), null);
        Assert.Null(e);
        Assert.Equal(0, n);
    }

    [Fact]
    public void Expired_without_successor_is_reported()
    {
        var (e, _) = CertRules.Earliest(new[] { C("CN=alt", -3), C("CN=neu", 300) }, "");
        Assert.Equal("CN=alt", e!.Subject);
    }
}
