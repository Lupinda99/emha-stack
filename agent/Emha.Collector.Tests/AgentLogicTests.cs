using Emha.Collector.Core;
using Xunit;

namespace Emha.Collector.Tests;

public sealed class ClockSyncTests
{
    private static readonly DateTime T0 = new(2026, 9, 26, 10, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void Offset_uses_the_midpoint_of_the_round_trip()
    {
        var c = new ClockSync();
        // Anfrage 10:00:00, Antwort 10:00:02, Server sagte 10:10:01 → Uhr geht 10 min NACH.
        Assert.True(c.Update("2026-09-26T10:10:01.000Z", T0, T0.AddSeconds(2)));
        Assert.Equal(600, c.OffsetSeconds);
        Assert.Equal(T0.AddMinutes(10), c.ServerNow(T0));
    }

    [Fact]
    public void Expiry_follows_the_server_clock()
    {
        var c = new ClockSync();
        var expires = T0.AddMinutes(5);
        // Eigene Uhr 10:00, Befehl bis 10:05 → nach eigener Uhr gültig …
        Assert.False(c.IsExpired(expires, T0));
        // … aber die Uhr geht 10 min nach: nach Serverzeit ist er abgelaufen.
        c.Update("2026-09-26T10:10:00Z", T0, T0);
        Assert.True(c.IsExpired(expires, T0));
        // Der umgekehrte Fall aus dem Audit: Uhr geht VOR, Befehl wäre sonst zu früh verworfen.
        var ahead = new ClockSync();
        ahead.Update("2026-09-26T09:50:00Z", T0, T0);
        Assert.False(ahead.IsExpired(T0.AddMinutes(-5), T0));
        Assert.False(c.IsExpired(null, T0));
    }

    [Fact]
    public void Bad_measurements_are_ignored()
    {
        var c = new ClockSync();
        Assert.False(c.Update("kaputt", T0, T0));
        Assert.False(c.Update("2026-09-26T10:00:00Z", T0, T0.AddMinutes(2)));   // zu lange unterwegs
        Assert.False(c.Update("2026-09-26T10:00:00Z", T0, T0.AddSeconds(-1)));  // Rückwärts
        Assert.Null(c.OffsetSeconds);
    }

    [Theory]
    [InlineData(null, "stimmt")]
    [InlineData(30, "stimmt")]
    [InlineData(600, "geht 10 min nach")]
    [InlineData(-7200, "geht 2 h vor")]
    public void Describe(int? seconds, string expected) => Assert.Equal(expected, ClockSync.Describe(seconds));
}

public sealed class AuthGuardTests
{
    private static readonly DateTime T0 = new(2026, 9, 26, 10, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void Rejected_credential_is_retried_after_5_minutes_then_hourly()
    {
        var g = new AuthGuard();
        Assert.True(g.MayAttempt("emha_a", T0));
        g.Rejected("emha_a", 401, T0);
        Assert.False(g.MayAttempt("emha_a", T0.AddMinutes(4)));
        Assert.True(g.MayAttempt("emha_a", T0.AddMinutes(5)), "erster Aussetzer: kurz");
        var t1 = T0.AddMinutes(5);
        g.Rejected("emha_a", 401, t1);
        Assert.False(g.MayAttempt("emha_a", t1.AddMinutes(59)), "dauerhaft: nur stündlich");
        Assert.True(g.MayAttempt("emha_a", t1.AddMinutes(60)));
        g.Rejected("emha_a", 410, t1.AddMinutes(60));
        Assert.False(g.MayAttempt("emha_a", t1.AddMinutes(119)));
        Assert.Equal(410, g.LastStatus);
    }

    [Fact]
    public void A_new_credential_lifts_the_pause_at_once()
    {
        var g = new AuthGuard();
        g.Rejected("emha_alt", 410, T0);
        Assert.True(g.MayAttempt("emha_neu", T0.AddMinutes(1)));   // Wiederanlauf-Skript hat getauscht
        g.Accepted("emha_alt");
        Assert.True(g.MayAttempt("emha_alt", T0.AddMinutes(1)));
    }

    [Fact]
    public void Previous_credential_is_tried_once_and_only_within_48_hours()
    {
        var g = new AuthGuard();
        Assert.True(g.ShouldTryPrevious("emha_neu", T0.AddHours(-47), T0));
        Assert.False(g.ShouldTryPrevious("emha_neu", T0.AddHours(-47), T0), "nur einmal je abgelehntem Credential");
        Assert.False(new AuthGuard().ShouldTryPrevious("emha_neu", T0.AddHours(-49), T0), "nach 48 h gilt es auch serverseitig nicht mehr");
        Assert.False(new AuthGuard().ShouldTryPrevious("emha_neu", null, T0));
        // Nach einer erfolgreichen Anmeldung darf beim nächsten 401 erneut zurückgefallen werden.
        g.Accepted("emha_neu");
        Assert.True(g.ShouldTryPrevious("emha_neu", T0.AddHours(-1), T0));
    }

    [Fact]
    public void Previous_credential_pack_roundtrip()
    {
        var packed = AuthGuard.PackPrevious("emha_vorher_1234567890abcdef", T0);
        var back = AuthGuard.UnpackPrevious(packed);
        Assert.NotNull(back);
        Assert.Equal("emha_vorher_1234567890abcdef", back!.Value.Credential);
        Assert.Equal(T0, back.Value.RetiredAtUtc);
        Assert.Null(AuthGuard.UnpackPrevious(""));
        Assert.Null(AuthGuard.UnpackPrevious("kein-datum\nemha_x"));
    }
}

public sealed class CommandRegistryTests
{
    [Fact]
    public void Cancel_while_waiting_prevents_the_start()
    {
        var r = new CommandRegistry();
        r.Register("a");
        Assert.Equal(CommandRegistry.CancelOutcome.Pending, r.RequestCancel("a", "moritz"));
        using var cts = new CancellationTokenSource();
        Assert.False(r.Start("a", cts, null));
        Assert.True(r.IsCancelled("a"));
        Assert.Equal("moritz", r.RequestedBy("a"));
    }

    [Fact]
    public void Cancel_while_running_cancels_and_kills()
    {
        var r = new CommandRegistry();
        r.Register("b");
        using var cts = new CancellationTokenSource();
        var killed = 0;
        Assert.True(r.Start("b", cts, () => killed++));
        Assert.Equal(CommandRegistry.CancelOutcome.Running, r.RequestCancel("b"));
        Assert.True(cts.IsCancellationRequested);
        Assert.Equal(1, killed);
        Assert.Equal(CommandRegistry.CancelOutcome.AlreadyRequested, r.RequestCancel("b"));
        Assert.Equal(1, killed);
    }

    [Fact]
    public void Unknown_or_finished_commands_are_reported_as_such()
    {
        var r = new CommandRegistry();
        Assert.Equal(CommandRegistry.CancelOutcome.Unknown, r.RequestCancel("x"));
        r.Register("c");
        r.Remove("c");
        Assert.Equal(CommandRegistry.CancelOutcome.Unknown, r.RequestCancel("c"));
        Assert.Equal(0, r.Count);
    }
}

public sealed class AgentCommandsTests
{
    [Theory]
    [InlineData("CANCEL_COMMAND", true)]
    [InlineData("PROCESS_KILL", true)]
    [InlineData("PROCESS_LIST", true)]
    [InlineData("REMOTE_RESET", true)]
    [InlineData("REMOTE_INSTALL", false)]
    [InlineData("RUN_SCRIPT", false)]
    [InlineData("UNINSTALL_AGENT", false)]
    public void KillSwitchExempt(string type, bool expected) => Assert.Equal(expected, AgentCommands.KillSwitchExempt(type));

    [Theory]
    [InlineData("PC-0815", "pc-0815", true)]
    [InlineData("pc-0815.firma.local", "PC-0815", true)]
    [InlineData(" PC-0815 ", "PC-0815", true)]
    [InlineData("PC-0816", "PC-0815", false)]
    [InlineData("", "PC-0815", false)]
    public void HostnameMatches(string expected, string machine, bool ok) =>
        Assert.Equal(ok, AgentCommands.HostnameMatches(expected, machine));
}

public sealed class EnrollTokenTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "enroll-test-" + Guid.NewGuid().ToString("N"));

    public EnrollTokenTests() => Directory.CreateDirectory(_dir);

    public void Dispose()
    {
        try { Directory.Delete(_dir, true); } catch { }
    }

    [Fact]
    public void Token_from_msi_file_name()
    {
        const string tok = "emha_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
        Assert.Equal(43, tok.Length - 5);
        Assert.Equal(tok, EnrollToken.FromFileName($@"C:\Users\x\Downloads\EMHA-Agent-Musterbau-Ulm_{tok}.msi"));
        Assert.Equal(tok, EnrollToken.FromFileName($"\"D:\\share\\EMHA-Agent-Muster_{tok} (1).msi\""));
        Assert.Equal("", EnrollToken.FromFileName(@"C:\x\EmhaCollector.msi"));
        Assert.Equal("", EnrollToken.FromFileName($"EMHA_{tok}X.msi"));
        Assert.Equal("", EnrollToken.FromFileName(null));
    }

    [Fact]
    public void Reads_the_token_and_deletes_the_file()
    {
        var f = Path.Combine(_dir, "token.txt");
        File.WriteAllText(f, "\uFEFF\n  emha_abcdefghijklmnopqrstuvwxyz012345  \r\n");
        var t = EnrollToken.ReadAndDelete(f, out var err, out var del);
        Assert.Equal("emha_abcdefghijklmnopqrstuvwxyz012345", t);
        Assert.Equal("", err);
        Assert.Equal("", del);
        Assert.False(File.Exists(f));
    }

    [Fact]
    public void Garbage_is_rejected_and_NOT_deleted()
    {
        var f = Path.Combine(_dir, "boese.txt");
        File.WriteAllText(f, "emha_x'; Remove-Item C:\\ -Recurse");
        Assert.Null(EnrollToken.ReadAndDelete(f, out var err, out _));
        Assert.Contains("keinen gültigen Token", err);
        Assert.True(File.Exists(f), "ein vertippter Pfad darf nichts zerstören");
    }

    [Fact]
    public void Missing_or_oversized_files()
    {
        Assert.Null(EnrollToken.ReadAndDelete(Path.Combine(_dir, "fehlt.txt"), out var err, out _));
        Assert.Contains("nicht gefunden", err);
        var big = Path.Combine(_dir, "gross.txt");
        File.WriteAllText(big, "emha_" + new string('a', 5000));
        Assert.Null(EnrollToken.ReadAndDelete(big, out err, out _));
        Assert.True(File.Exists(big));
    }
}
