using System.Text.Json;
using AiAgent.Backend.Dtos.Admin;
using AiAgent.Backend.Entities.Admin;
using AiAgent.Backend.Services.Chat.Orchestration;
using SqlSugar;

namespace AiAgent.Backend.Services.Admin;

internal enum AdminHealthPeriod { Day, Month, Year }

internal sealed class AdminHealthHistoryStore(ISqlSugarClient database, TimeProvider clock)
{
    private static readonly TimeOnly Midnight = TimeOnly.MinValue;

    internal DateOnly Today => ChatDeliveryHealth.BeijingDate(clock.GetUtcNow());

    internal async Task SaveAsync(AdminHealthHistoryCapture capture, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        using var db = database.CopyNew();
        db.Ado.CommandTimeOut = 5;
        var row = new AiAdminHealthDay
        {
            Id = capture.Id, BusinessDate = capture.Date.ToDateTime(Midnight), ObservedAtUtc = capture.ObservedAtUtc.UtcDateTime,
            MetricsJson = JsonSerializer.Serialize(capture.Metrics)
        };
        // Only this collector owns the key. Retrying a snapshot replaces its counters without adding them again.
        if (await db.Updateable(row).ExecuteCommandAsync(cancellationToken) == 0)
            await db.Insertable(row).ExecuteCommandAsync(cancellationToken);
    }

    internal async Task<AdminHealthHistoryDto> ReadAsync(AdminHealthPeriod period, DateOnly through, CancellationToken cancellationToken)
    {
        var current = StartOf(through, period);
        var from = period switch
        {
            AdminHealthPeriod.Day => current.AddDays(-29),
            AdminHealthPeriod.Month => current.AddMonths(-11),
            _ => current.AddYears(-4)
        };
        var firstDay = from.ToDateTime(Midnight);
        var endDay = through.ToDateTime(Midnight);
        using var db = database.CopyNew();
        db.Ado.CommandTimeOut = 5;
        var rows = await db.Queryable<AiAdminHealthDay>().Where(row => row.BusinessDate >= firstDay && row.BusinessDate <= endDay)
            .Select(row => new { row.BusinessDate, row.ObservedAtUtc, row.MetricsJson }).ToListAsync(cancellationToken);
        var periods = rows.GroupBy(row => StartOf(DateOnly.FromDateTime(row.BusinessDate), period)).OrderByDescending(group => group.Key)
            .Select(group =>
            {
                var merged = new AdminHealthHistoryMetrics();
                foreach (var row in group)
                    merged.Merge(JsonSerializer.Deserialize<AdminHealthHistoryMetrics>(row.MetricsJson) ?? throw new JsonException("Health metrics are empty."));

                return new AdminHealthPeriodDto(group.Key, group.Select(row => row.BusinessDate).Distinct().Count(),
                    ChatDeliveryHealth.SummarizeOutcomes(merged.Outcomes), ChatDeliveryHealth.Summarize(merged.Histogram, DeliveryStage.Start),
                    ChatDeliveryHealth.Summarize(merged.Histogram, DeliveryStage.FirstContent), ChatDeliveryHealth.Summarize(merged.Histogram, DeliveryStage.Completion),
                    merged.DatabaseReachable, merged.DatabaseUnavailable, merged.DatabaseUnconfigured,
                    merged.DatabaseReachable == 0 ? null : Math.Round(merged.DatabaseElapsedSumMs / merged.DatabaseReachable, 1),
                    merged.WaitingPeak, merged.RunningPeak, merged.RuntimeSamples, merged.WorkingSetPeakBytes,
                    merged.ManagedMemoryPeakBytes, merged.ThreadPoolPendingPeak);
            }).ToArray();
        DateTimeOffset? latest = rows.Count == 0 ? null : new DateTimeOffset(rows.Max(row => row.ObservedAtUtc).Ticks, TimeSpan.Zero);
        return new(period.ToString().ToLowerInvariant(), from, through, Today, latest, periods);
    }

    private static DateOnly StartOf(DateOnly date, AdminHealthPeriod period) => period switch
    {
        AdminHealthPeriod.Month => new(date.Year, date.Month, 1),
        AdminHealthPeriod.Year => new(date.Year, 1, 1),
        _ => date
    };
}
