using AiAgent.Backend.Services.Chat.Orchestration;

namespace AiAgent.Backend.Services.Admin;

// Positional buckets share the live collector's fixed outcome and latency order.
internal sealed class AdminHealthHistoryMetrics
{
    public long[] Outcomes { get; set; } = new long[ChatDeliveryHealth.OutcomeCount];
    public long[] Histogram { get; set; } = new long[ChatDeliveryHealth.HistogramSize];
    public long DatabaseReachable { get; set; }
    public long DatabaseUnavailable { get; set; }
    public long DatabaseUnconfigured { get; set; }
    public double DatabaseElapsedSumMs { get; set; }
    public int WaitingPeak { get; set; }
    public int RunningPeak { get; set; }
    public long RuntimeSamples { get; set; }
    public long WorkingSetPeakBytes { get; set; }
    public long ManagedMemoryPeakBytes { get; set; }
    public long ThreadPoolPendingPeak { get; set; }

    internal AdminHealthHistoryMetrics Copy()
    {
        var copy = (AdminHealthHistoryMetrics)MemberwiseClone();
        copy.Outcomes = (long[])Outcomes.Clone();
        copy.Histogram = (long[])Histogram.Clone();
        return copy;
    }

    internal void Merge(AdminHealthHistoryMetrics next)
    {
        if (next.Outcomes.Length != Outcomes.Length || next.Histogram.Length != Histogram.Length)
            throw new InvalidOperationException("Stored health metrics use an unsupported bucket layout.");

        for (var i = 0; i < Outcomes.Length; i++) Outcomes[i] += next.Outcomes[i];
        for (var i = 0; i < Histogram.Length; i++) Histogram[i] += next.Histogram[i];
        DatabaseReachable += next.DatabaseReachable;
        DatabaseUnavailable += next.DatabaseUnavailable;
        DatabaseUnconfigured += next.DatabaseUnconfigured;
        DatabaseElapsedSumMs += next.DatabaseElapsedSumMs;
        WaitingPeak = Math.Max(WaitingPeak, next.WaitingPeak);
        RunningPeak = Math.Max(RunningPeak, next.RunningPeak);
        RuntimeSamples += next.RuntimeSamples;
        WorkingSetPeakBytes = Math.Max(WorkingSetPeakBytes, next.WorkingSetPeakBytes);
        ManagedMemoryPeakBytes = Math.Max(ManagedMemoryPeakBytes, next.ManagedMemoryPeakBytes);
        ThreadPoolPendingPeak = Math.Max(ThreadPoolPendingPeak, next.ThreadPoolPendingPeak);
    }
}

internal sealed record AdminHealthHistoryCapture(string Id, DateOnly Date, DateTimeOffset ObservedAtUtc, long Revision,
    AdminHealthHistoryMetrics Metrics);
