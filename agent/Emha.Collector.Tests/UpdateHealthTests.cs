using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

public sealed class UpdateHealthTests
{
    private static readonly DateTime Start = new(2026, 12, 3, 10, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void Status_after_the_start_is_fresh()
    {
        Assert.True(UpdateHealth.StatusIsFresh(true, Start.AddSeconds(60), Start.AddSeconds(60), Start));
    }

    [Fact]
    public void Status_from_before_the_start_is_stale()
    {
        Assert.False(UpdateHealth.StatusIsFresh(true, Start.AddMinutes(-3), Start.AddMinutes(-3), Start));
        // Datei neu geschrieben, aber mit altem Zeitstempel im Inhalt.
        Assert.False(UpdateHealth.StatusIsFresh(true, Start.AddMinutes(-3), Start.AddSeconds(10), Start));
        // Inhalt frisch, Datei aber älter als der Start.
        Assert.False(UpdateHealth.StatusIsFresh(true, Start.AddSeconds(10), Start.AddSeconds(-1), Start));
    }

    [Fact]
    public void A_failed_status_is_never_healthy()
    {
        Assert.False(UpdateHealth.StatusIsFresh(false, Start.AddSeconds(60), Start.AddSeconds(60), Start));
    }

    [Fact]
    public void Comparison_is_in_utc_whatever_the_kind()
    {
        // Der Fehler bis 2.9: Start als Ortszeit, Status in UTC. Ein Start in Ortszeit muss
        // dasselbe ergeben wie derselbe Augenblick in UTC — in jeder Zeitzone.
        var localStart = Start.ToLocalTime();
        Assert.True(UpdateHealth.StatusIsFresh(true, Start.AddSeconds(60), Start.AddSeconds(60), localStart));
        Assert.False(UpdateHealth.StatusIsFresh(true, Start.AddSeconds(-60), Start.AddSeconds(-60), localStart));
        // Ohne Art (so liefert es mancher Leser) gilt der Wert als UTC.
        var unspecified = DateTime.SpecifyKind(Start.AddSeconds(60), DateTimeKind.Unspecified);
        Assert.True(UpdateHealth.StatusIsFresh(true, unspecified, Start.AddSeconds(60), Start));
    }
}
