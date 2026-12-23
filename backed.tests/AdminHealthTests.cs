using System;
using System.Collections.Generic;
using System.Diagnostics;
using AiAgent.Backend.Dtos.Admin;
using AiAgent.Backend.Entities.Admin;
using System.Threading.Tasks;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat.Orchestration;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;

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

    [Fact]
    public async Task StoredHistorySurvivesRestartAndMergesRawBucketsAcrossBeijingDaysMonthsAndYears()
    {
        using var fixture = new HealthDatabase();
        using var database = fixture.Open();
        var clock = new TestClock(new(2026, 12, 31, 15, 59, 0, TimeSpan.Zero));
        var health = new ChatDeliveryHealth(clock);
        var store = new AdminHealthHistoryStore(database, clock);
        health.Accepted();
        health.Finished(started: false, DeliveryOutcome.Failed);
        var lastYear = Assert.Single(health.CaptureHistory());
        Assert.Equal(new DateOnly(2026, 12, 31), lastYear.Date);
        await store.SaveAsync(lastYear, default);
        await store.SaveAsync(lastYear, default);
        health.AcknowledgeHistory(lastYear);

        clock.Advance(1);
        Assert.Equal(new DateOnly(2027, 1, 1), store.Today);
        Complete(health, 51);
        var first = Assert.Single(health.CaptureHistory());
        await store.SaveAsync(first, default);
        for (var i = 1; i < 19; i++) Complete(health, 51);
        health.AcknowledgeHistory(first);
        var updated = Assert.Single(health.CaptureHistory());
        Assert.Equal(first.Id, updated.Id);
        Assert.Equal(19, updated.Metrics.Outcomes[(int)DeliveryOutcome.Completed]);
        await store.SaveAsync(updated, default);
        health.AcknowledgeHistory(updated);
        Assert.Empty(health.CaptureHistory());

        var restarted = new ChatDeliveryHealth(clock);
        restarted.SampleHistory(clock.GetUtcNow(), new("reachable", clock.GetUtcNow(), 3), new("fixture", "fixture", 1, 125, 80, 2, 3));
        await store.SaveAsync(Assert.Single(restarted.CaptureHistory()), default);
        clock.Advance(1440);
        var newDay = new ChatDeliveryHealth(clock);
        Complete(newDay, 951);
        newDay.SampleHistory(clock.GetUtcNow(), new("unavailable", clock.GetUtcNow(), 2), new("fixture", "fixture", 1, 99, 100, 2, 8));
        await store.SaveAsync(Assert.Single(newDay.CaptureHistory()), default);

        using var reopened = fixture.Open();
        var persisted = new AdminHealthHistoryStore(reopened, clock);
        var days = (await persisted.ReadAsync(AdminHealthPeriod.Day, persisted.Today, default)).Periods;
        Assert.Equal([new(2027, 1, 2), new(2027, 1, 1), new(2026, 12, 31)], days.Select(day => day.PeriodStart));
        Assert.Equal(1000, days[0].FirstContent.P95Ms);
        Assert.Equal(19, days[1].Outcomes.Completed);
        Assert.Equal(1, days[2].Outcomes.Failed);
        var months = (await persisted.ReadAsync(AdminHealthPeriod.Month, persisted.Today, default)).Periods;
        Assert.Equal(2, months[0].RecordedDays);
        Assert.Equal(20, months[0].Outcomes.Completed);
        Assert.Equal(20, months[0].FirstContent.Samples);
        Assert.Equal(100, months[0].FirstContent.P95Ms);
        Assert.Equal(1000, months[0].FirstContent.P99Ms);
        Assert.Equal(1, months[0].DatabaseReachable);
        Assert.Equal(1, months[0].DatabaseUnavailable);
        Assert.Equal(3, months[0].DatabaseMeanMs);
        Assert.Equal(125, months[0].WorkingSetPeakBytes);
        Assert.Equal(100, months[0].ManagedMemoryPeakBytes);
        Assert.Equal(8, months[0].ThreadPoolPendingPeak);
        Assert.Equal(1, months[1].Outcomes.Failed);

        var years = (await persisted.ReadAsync(AdminHealthPeriod.Year, persisted.Today, default)).Periods;
        Assert.Equal([new(2027, 1, 1), new(2026, 1, 1)], years.Select(year => year.PeriodStart));
        Assert.Equal(20, years[0].Outcomes.Completed);
        Assert.Equal(1, years[1].Outcomes.Failed);
        var throughJanuary1 = await persisted.ReadAsync(AdminHealthPeriod.Year, new(2027, 1, 1), default);
        Assert.Equal(19, throughJanuary1.Periods[0].Outcomes.Completed);
    }

    [Fact]
    public async Task HistoryWorkerWaitsForListeningAndFlushesUnwrittenDeliveriesOnShutdown()
    {
        using var fixture = new HealthDatabase();
        using var database = fixture.Open();
        var clock = new TestClock();
        var delivery = new ChatDeliveryHealth(clock);
        var store = new AdminHealthHistoryStore(database, clock);
        var health = new AdminHealthService(delivery, new ConfigurationBuilder().Build(), clock, NullLogger<AdminHealthService>.Instance);
        using var lifetime = new ListeningLifetime();
        using var worker = new AdminHealthHistoryWorker(health, delivery, store, lifetime, NullLogger<AdminHealthHistoryWorker>.Instance);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        await worker.StartAsync(timeout.Token);
        Assert.Empty((await store.ReadAsync(AdminHealthPeriod.Day, store.Today, timeout.Token)).Periods);
        lifetime.Listen();
        AdminHealthHistoryDto history;
        do
        {
            history = await store.ReadAsync(AdminHealthPeriod.Day, store.Today, timeout.Token);
            if (history.Periods.Length == 0) await Task.Delay(25, timeout.Token);
        } while (history.Periods.Length == 0);
        Assert.Equal(1, history.Periods[0].RuntimeSamples);

        Complete(delivery, 200);
        await worker.StopAsync(timeout.Token);
        using var reopened = fixture.Open();
        var final = await new AdminHealthHistoryStore(reopened, clock).ReadAsync(AdminHealthPeriod.Day, store.Today, timeout.Token);
        Assert.Equal(1, Assert.Single(final.Periods).Outcomes.Completed);
    }

    [Fact]
    public async Task HistoryEndpointRejectsNonAdminsAndInvalidDateOrPeriod()
    {
        using var fixture = new HealthDatabase();
        using var database = fixture.Open();
        var history = new AdminHealthHistoryStore(database, new TestClock());
        var context = new DefaultHttpContext();
        async Task<int?> Status(string? period, string? through = null) =>
            Assert.IsAssignableFrom<IStatusCodeHttpResult>(await AdminHealthEndpoint.ReadHistoryAsync(context, history, period, through, default)).StatusCode;
        Assert.Equal(401, await Status("day"));
        context.Features.Set(new AuthenticatedUser("fixture", "fixture", "user"));
        Assert.Equal(403, await Status("month"));
        context.Features.Set(new AuthenticatedUser("fixture-admin", "fixture-admin", "admin"));
        Assert.Equal(400, await Status("week"));
        Assert.Equal(400, await Status("year", "2027-02-30"));
        Assert.Equal(400, await Status("year", "2027-01-01"));
        var result = Assert.IsAssignableFrom<IValueHttpResult>(await AdminHealthEndpoint.ReadHistoryAsync(context, history, "year", "2026-12-04", default));
        var response = Assert.IsType<AdminHealthHistoryDto>(result.Value);
        Assert.Equal("year", response.Period);
        Assert.Empty(response.Periods);
        Assert.Null(response.LatestObservationUtc);
        Assert.Equal("no-store", context.Response.Headers.CacheControl.ToString());
    }

    private static void Complete(ChatDeliveryHealth health, double elapsed)
    {
        health.Accepted();
        health.Observe(DeliveryStage.Start, elapsed);
        health.Observe(DeliveryStage.FirstContent, elapsed);
        health.Observe(DeliveryStage.Completion, elapsed);
        health.Finished(started: true, DeliveryOutcome.Completed);
    }

    private sealed class HealthDatabase : IDisposable
    {
        private readonly string path = System.IO.Path.Combine(System.IO.Path.GetTempPath(), $"admin-health-{Guid.NewGuid():N}.db");

        internal ISqlSugarClient Open()
        {
            var db = new SqlSugarClient(new ConnectionConfig { DbType = DbType.Sqlite, ConnectionString = $"Data Source={path};Pooling=False",
                IsAutoCloseConnection = true, InitKeyType = InitKeyType.Attribute,
                ConfigureExternalServices = new() { EntityService = (_, column) => { if (column.DataType == "nvarchar(max)") column.DataType = "text"; } } });
            if (!System.IO.File.Exists(path)) db.CodeFirst.InitTables<AiAdminHealthDay>();
            return db;
        }

        public void Dispose() => System.IO.File.Delete(path);
    }

    private sealed class ListeningLifetime : IHostApplicationLifetime, IDisposable
    {
        private readonly CancellationTokenSource started = new();
        public CancellationToken ApplicationStarted => started.Token;
        public CancellationToken ApplicationStopping => CancellationToken.None;
        public CancellationToken ApplicationStopped => CancellationToken.None;
        public void Listen() => started.Cancel();
        public void StopApplication() { }
        public void Dispose() => started.Dispose();
    }

    private sealed class TestClock(DateTimeOffset? at = null) : TimeProvider
    {
        private DateTimeOffset _now = at ?? new(2026, 12, 4, 0, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => _now;
        public void Advance(int minutes) => _now = _now.AddMinutes(minutes);
    }
}
