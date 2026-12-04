using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading.Tasks;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat.Orchestration;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace AiAgent.Backend.Tests;

public sealed class AdminHealthTests
{
    [Fact]
    public void MilestonesTrackQueueTransitionsAndExpireWithTheMinuteWindow()
    {
        var clock = new TestClock();
        var health = new ChatDeliveryHealth(clock);
        var probe = ChatDeliveryProbe.Create(Stopwatch.GetTimestamp(), true, null, health)!;
        Assert.Null(ChatDeliveryProbe.Create(Stopwatch.GetTimestamp(), false, null, health));

        probe.Observe("delivery_accepted");
        Assert.Equal(1, health.Snapshot().Waiting);
        probe.Observe("delivery_started");
        Assert.Equal(0, health.Snapshot().Waiting);
        Assert.Equal(1, health.Snapshot().Running);
        probe.Observe("content");
        probe.Observe("content", hasText: true);
        probe.Observe("content", hasText: true);
        probe.Observe("done", hasText: true);
        probe.Observe("completed");
        probe.Finish();

        Assert.Equal(0, health.Snapshot().Running);
        Assert.Equal(1, health.Snapshot().FirstContent.Samples);
        Assert.Equal(1, health.Snapshot().Completion.Samples);
        Assert.Equal(1, Assert.Single(health.Snapshot().Minutes).Completed);

        clock.Advance(1);
        for (var sample = 0; sample < 10; sample++)
        {
            health.Accepted();
            health.Observe(DeliveryStage.Start, sample < 9 ? 51 : 251);
            health.Finished(started: true, DeliveryOutcome.Failed);
        }
        clock.Advance(ChatDeliveryHealth.WindowMinutes - 1);
        var snapshot = health.Snapshot();
        Assert.Equal(ChatDeliveryHealth.WindowMinutes, snapshot.Minutes.Length);
        Assert.Equal(0, snapshot.Outcomes.Completed);
        Assert.Equal(10, snapshot.Outcomes.Failed);
        Assert.Equal(100, snapshot.Start.P50Ms);
        Assert.Equal(500, snapshot.Start.P95Ms);
        Assert.Equal(500, snapshot.Start.P99Ms);
        Assert.Null(snapshot.FirstContent.P95Ms);
        Assert.Equal(10, snapshot.Minutes[0].Failed);

        clock.Advance(1);
        Assert.Equal(0, health.Snapshot().Start.Samples);
        Assert.Equal(0, health.Snapshot().Outcomes.Failed);
    }

    [Fact]
    public async Task EndpointRequiresAdminAndReusesTheDatabaseProbeWithinItsLifetime()
    {
        var clock = new TestClock();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>()).Build();
        var service = new AdminHealthService(new ChatDeliveryHealth(clock), configuration, clock, NullLogger<AdminHealthService>.Instance);
        var context = new DefaultHttpContext();

        var anonymous = Assert.IsAssignableFrom<IStatusCodeHttpResult>(await AdminHealthEndpoint.ReadAsync(context, service, default));
        Assert.Equal(401, anonymous.StatusCode);
        context.Features.Set(new AuthenticatedUser("fixture", "fixture", "user"));
        var ordinary = Assert.IsAssignableFrom<IStatusCodeHttpResult>(await AdminHealthEndpoint.ReadAsync(context, service, default));
        Assert.Equal(403, ordinary.StatusCode);
        context.Features.Set(new AuthenticatedUser("fixture-admin", "fixture-admin", "admin"));
        var administrator = Assert.IsAssignableFrom<IValueHttpResult>(await AdminHealthEndpoint.ReadAsync(context, service, default));
        var snapshot = Assert.IsType<AiAgent.Backend.Dtos.Admin.AdminHealthSnapshotDto>(administrator.Value);
        Assert.Equal("no-store", context.Response.Headers.CacheControl.ToString());
        Assert.Equal("unconfigured", snapshot.Database.Status);

        configuration["ConnectionStrings:Default"] = "invalid-fixture-value";
        Assert.Same(snapshot.Database, (await service.ReadAsync(default)).Database);
        clock.Advance(1);
        var failure = await service.ReadAsync(default);
        Assert.Equal("unavailable", failure.Database.Status);
        Assert.NotNull(failure.Database.ElapsedMs);
        Assert.Equal(clock.GetUtcNow(), failure.Database.CheckedAtUtc);
    }

    private sealed class TestClock : TimeProvider
    {
        private DateTimeOffset _now = new(2026, 12, 4, 0, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => _now;
        public void Advance(int minutes) => _now = _now.AddMinutes(minutes);
    }
}
