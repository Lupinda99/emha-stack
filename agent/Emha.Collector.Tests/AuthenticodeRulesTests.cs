using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

public sealed class AuthenticodeRulesTests
{
    private const string Pin = "f9ceaa3ef6977d7203c03eca1c3710f21b880292a62b2b03253801c9e8565a74";
    private const string Other = "ecc604b668b71585000000000000000000000000000000000000000000000000";
    private const string Subject = "CN=EMHA Agent, O=emha.app";
    private static readonly string[] Pins = { Pin };
    private static readonly string[] None = Array.Empty<string>();

    [Fact]
    public void Pinned_certificate_passes_without_a_trusted_root()
    {
        Assert.Equal("", AuthenticodeRules.Judge(AuthenticodeRules.UntrustedRoot, Pin, Subject, Pins, None));
        Assert.Equal("", AuthenticodeRules.Judge(AuthenticodeRules.UntrustedRoot, Pin.ToUpperInvariant(), Subject, Pins, None));
        Assert.Equal("", AuthenticodeRules.Judge(AuthenticodeRules.Trusted, Pin, Subject, Pins, None));
    }

    [Fact]
    public void Foreign_self_signed_certificate_with_the_same_name_is_refused()
    {
        Assert.NotEqual("", AuthenticodeRules.Judge(AuthenticodeRules.UntrustedRoot, Other, Subject, Pins, None));
        Assert.NotEqual("", AuthenticodeRules.Judge(AuthenticodeRules.UntrustedRoot, "", Subject, Pins, None));
        Assert.NotEqual("", AuthenticodeRules.Judge(AuthenticodeRules.UntrustedRoot, Other, Subject, None, None));
        // Ein leerer Eintrag in der Liste darf ein nicht ermitteltes Zertifikat nicht durchwinken.
        Assert.NotEqual("", AuthenticodeRules.Judge(AuthenticodeRules.UntrustedRoot, "", Subject, new[] { "" }, None));
    }

    [Theory]
    [InlineData(0x800B0100u)]   // nicht signiert
    [InlineData(0x80096010u)]   // verändert
    [InlineData(0x800B0003u)]
    [InlineData(0x800B0101u)]   // abgelaufen
    [InlineData(0x80092010u)]   // gesperrt
    public void Any_other_verdict_is_refused_even_for_the_pinned_certificate(uint result)
    {
        Assert.NotEqual("", AuthenticodeRules.Judge(result, Pin, Subject, Pins, None));
    }

    [Fact]
    public void With_a_pin_a_trusted_signature_of_someone_else_is_not_enough()
    {
        Assert.NotEqual("", AuthenticodeRules.Judge(AuthenticodeRules.Trusted, Other, "CN=Fremder Hersteller", Pins, None));
        // Vertrauenswürdig, aber das Zertifikat ließ sich nicht ermitteln: mit Anheftung abgelehnt.
        Assert.NotEqual("", AuthenticodeRules.Judge(AuthenticodeRules.Trusted, "", "", Pins, None));
    }

    [Fact]
    public void Expected_publisher_passes_with_a_trusted_chain_only()
    {
        var publishers = new[] { "EMHA GmbH" };
        Assert.Equal("", AuthenticodeRules.Judge(AuthenticodeRules.Trusted, Other, "CN=EMHA GmbH, C=DE", Pins, publishers));
        Assert.NotEqual("", AuthenticodeRules.Judge(AuthenticodeRules.Trusted, Other, "CN=Fremder Hersteller", Pins, publishers));
        Assert.NotEqual("", AuthenticodeRules.Judge(AuthenticodeRules.Trusted, Other, "", None, publishers));
        // Der Name allein genügt nie: selbst ausgestellt und nicht angeheftet bleibt abgelehnt.
        Assert.NotEqual("", AuthenticodeRules.Judge(AuthenticodeRules.UntrustedRoot, Other, "CN=EMHA GmbH, C=DE", Pins, publishers));
    }

    [Fact]
    public void Without_pin_and_publisher_any_trusted_signature_passes_as_before()
    {
        Assert.Equal("", AuthenticodeRules.Judge(AuthenticodeRules.Trusted, Other, "CN=Irgendwer", None, None));
    }
}
