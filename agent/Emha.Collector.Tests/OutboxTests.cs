using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

public sealed class OutboxPolicyTests
{
    [Theory]
    [InlineData(200, "Sent")]
    [InlineData(204, "Sent")]
    [InlineData(0, "Retry")]      // kein Netz
    [InlineData(408, "Retry")]
    [InlineData(429, "Retry")]    // Kern von P1-8: Bremse ist KEIN Verwerfen
    [InlineData(500, "Retry")]
    [InlineData(503, "Retry")]
    [InlineData(401, "Hold")]
    [InlineData(403, "Hold")]
    [InlineData(410, "Hold")]
    [InlineData(400, "Drop")]
    [InlineData(404, "Drop")]
    [InlineData(409, "Drop")]
    [InlineData(413, "Drop")]
    [InlineData(422, "Drop")]
    public void Classify(int status, string expected) =>
        Assert.Equal(expected, OutboxPolicy.Classify(status).ToString());

    [Fact]
    public void RetryAfter_wins_and_is_capped()
    {
        Assert.Equal(TimeSpan.FromSeconds(120), OutboxPolicy.Delay(OutboxDecision.Retry, TimeSpan.FromSeconds(120), 1));
        Assert.Equal(OutboxPolicy.MaxRetryAfter, OutboxPolicy.Delay(OutboxDecision.Retry, TimeSpan.FromDays(3), 1));
        Assert.Equal(OutboxPolicy.HoldDelay, OutboxPolicy.Delay(OutboxDecision.Hold, TimeSpan.FromSeconds(5), 1));
    }

    [Fact]
    public void Backoff_grows_and_stops_at_the_cap()
    {
        var rnd = new Random(1);
        var d1 = OutboxPolicy.Delay(OutboxDecision.Retry, null, 1, rnd);
        var d4 = OutboxPolicy.Delay(OutboxDecision.Retry, null, 4, rnd);
        var d20 = OutboxPolicy.Delay(OutboxDecision.Retry, null, 20, rnd);
        Assert.InRange(d1.TotalSeconds, 24, 36);            // 30 s ± 20 %
        Assert.InRange(d4.TotalSeconds, 192, 288);          // 240 s ± 20 %
        Assert.InRange(d20.TotalSeconds, 1440, 2160);       // Deckel 30 min ± 20 %
    }

    [Fact]
    public void ParseRetryAfter_seconds_and_date()
    {
        var now = new DateTime(2026, 9, 26, 10, 0, 0, DateTimeKind.Utc);
        Assert.Equal(TimeSpan.FromSeconds(90), OutboxPolicy.ParseRetryAfter("90", now));
        Assert.Equal(TimeSpan.FromMinutes(5), OutboxPolicy.ParseRetryAfter("Sat, 26 Sep 2026 10:05:00 GMT", now));
        Assert.Null(OutboxPolicy.ParseRetryAfter("bald", now));
        Assert.Null(OutboxPolicy.ParseRetryAfter("", now));
    }

    [Fact]
    public void Enrollment_backoff_is_one_minute_to_one_hour()
    {
        var rnd = new Random(7);
        Assert.InRange(Backoff.Enrollment(1, null, rnd).TotalSeconds, 48, 72);
        Assert.InRange(Backoff.Enrollment(3, null, rnd).TotalSeconds, 192, 288);
        Assert.True(Backoff.Enrollment(30, null, rnd) <= Backoff.EnrollMax);
        Assert.Equal(TimeSpan.FromMinutes(20), Backoff.Enrollment(1, TimeSpan.FromMinutes(20), rnd));
        Assert.Equal(Backoff.EnrollMax, Backoff.Enrollment(1, TimeSpan.FromHours(5), rnd));
    }

    [Fact]
    public void RetryState_roundtrip()
    {
        var s = new RetryState();
        var now = new DateTime(2026, 9, 26, 10, 0, 0, DateTimeKind.Utc);
        s.Failure(now, TimeSpan.FromMinutes(2), "HTTP 429; bitte warten");
        var back = RetryState.Parse(s.Serialize());
        Assert.Equal(1, back.Failures);
        Assert.Equal(now.AddMinutes(2), back.NextAttemptUtc);
        Assert.False(back.Due(now.AddMinutes(1)));
        Assert.True(back.Due(now.AddMinutes(2)));
        Assert.Equal(0, RetryState.Parse("Unsinn").Failures);
    }
}

public sealed class OutboxTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "outbox-test-" + Guid.NewGuid().ToString("N"));
    private DateTime _now = new(2026, 9, 26, 10, 0, 0, DateTimeKind.Utc);

    public void Dispose()
    {
        try { Directory.Delete(_dir, true); } catch { }
    }

    private Outbox Box(int max = 100) => new(_dir, max, () => _now);

    private static Func<Outbox.Item, Task<Outbox.SendResult>> Server(List<string> received, Func<Outbox.Item, int> status, TimeSpan? retryAfter = null) =>
        item =>
        {
            var s = status(item);
            if (s is >= 200 and < 300) received.Add(item.Body);
            return Task.FromResult(new Outbox.SendResult(s, retryAfter));
        };

    [Fact]
    public async Task Sends_in_order_and_empties()
    {
        var box = Box();
        for (var i = 1; i <= 5; i++) box.Add("metrics", $"m{i}");
        var got = new List<string>();
        var r = await box.FlushAsync(Server(got, _ => 200));
        Assert.Equal(new[] { "m1", "m2", "m3", "m4", "m5" }, got);
        Assert.Equal(5, r.Sent);
        Assert.Equal(0, r.Remaining);
    }

    [Fact]
    public async Task Status_429_keeps_everything_and_respects_retry_after()
    {
        var box = Box();
        box.Add("metrics", "m1");
        box.Add("metrics", "m2");
        var got = new List<string>();
        var r = await box.FlushAsync(Server(got, _ => 429, TimeSpan.FromMinutes(10)));
        Assert.Empty(got);
        Assert.Equal(2, r.Remaining);                       // nichts verworfen (bis 2.6: beide weg)
        Assert.Equal(OutboxDecision.Retry, r.Stopped);
        Assert.Equal(_now.AddMinutes(10), r.NextAttemptUtc);

        // Vor Ablauf der Pause wird gar nicht erst gesendet …
        _now = _now.AddMinutes(5);
        var calls = 0;
        r = await box.FlushAsync(_ => { calls++; return Task.FromResult(new Outbox.SendResult(200)); });
        Assert.Equal(0, calls);
        Assert.Equal(2, r.Remaining);

        // … danach in der ursprünglichen Reihenfolge.
        _now = _now.AddMinutes(6);
        r = await box.FlushAsync(Server(got, _ => 200));
        Assert.Equal(new[] { "m1", "m2" }, got);
        Assert.Equal(0, box.State.Failures);
    }

    [Fact]
    public async Task Order_is_kept_when_the_head_fails()
    {
        var box = Box();
        box.Add("metrics", "m1");
        box.Add("metrics", "m2");
        var got = new List<string>();
        // Das vorderste Paket scheitert vorübergehend: das zweite darf NICHT vorbeilaufen.
        await box.FlushAsync(Server(got, it => it.Body == "m1" ? 503 : 200));
        Assert.Empty(got);
        Assert.Equal(2, box.Count());
    }

    [Fact]
    public async Task Validation_errors_are_dropped_and_the_rest_continues()
    {
        var box = Box();
        box.Add("metrics", "kaputt");
        box.Add("metrics", "gut");
        var got = new List<string>();
        var r = await box.FlushAsync(Server(got, it => it.Body == "kaputt" ? 400 : 200));
        Assert.Equal(new[] { "gut" }, got);
        Assert.Equal(1, r.Dropped);
        Assert.Equal(0, r.Remaining);
    }

    [Fact]
    public async Task Auth_errors_hold_without_dropping()
    {
        var box = Box();
        box.Add("metrics", "m1");
        var r = await box.FlushAsync(Server(new List<string>(), _ => 401));
        Assert.Equal(OutboxDecision.Hold, r.Stopped);
        Assert.Equal(1, r.Remaining);
        Assert.Equal(_now + OutboxPolicy.HoldDelay, r.NextAttemptUtc);
    }

    [Fact]
    public void Results_keep_their_command_id()
    {
        var box = Box();
        var id = "0b8f5c2e-1111-4222-8333-944455556666";
        box.Add("result", "{\"status\":\"success\"}", id);
        var item = Assert.Single(box.Pending());
        Assert.Equal("result", item.Kind);
        Assert.Equal(id, item.Key);
        Assert.Throws<ArgumentException>(() => box.Add("result", "{}", "../../boese"));
    }

    [Fact]
    public void Names_from_agent_26_are_understood()
    {
        Assert.Equal(("metrics", ""), Outbox.ParseName("20260926-100000123-metrics"));
        Assert.Equal(("inventory", ""), Outbox.ParseName("20260926-100000123-inventory"));
        Assert.Equal(("result", "abc-123"), Outbox.ParseName("20260926-100000123-000001-result-abc-123"));
    }

    [Fact]
    public void Full_outbox_drops_oldest_metrics_first()
    {
        var box = Box(max: 3);
        box.Add("inventory", "inv");
        box.Add("metrics", "m1");
        box.Add("metrics", "m2");
        box.Add("metrics", "m3");
        var bodies = box.Pending().Select(p => p.Body).ToArray();
        Assert.Equal(new[] { "inv", "m2", "m3" }, bodies);
    }

    [Fact]
    public async Task NoteFailure_pauses_the_next_flush()
    {
        var box = Box();
        box.Add("metrics", "m1");
        box.NoteFailure(new Outbox.SendResult(429, TimeSpan.FromMinutes(3)));
        Assert.False(box.Due());
        var r = await box.FlushAsync(Server(new List<string>(), _ => 200));
        Assert.Equal(0, r.Sent);
        _now = _now.AddMinutes(4);
        Assert.True(box.Due());
    }
}
