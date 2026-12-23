using AiAgent.Backend.Dtos.Admin;
using AiAgent.Backend.Services.Admin;

namespace AiAgent.Backend.Services.Chat.Orchestration;

internal enum DeliveryOutcome { Completed, Failed, Cancelled, Held, Steered, Interrupted }
internal enum DeliveryStage { Start, FirstContent, Completion }

// Fixed-size per-minute histograms. Only milestones enter the lock, and payloads never enter the collector.
internal sealed class ChatDeliveryHealth(TimeProvider clock)
{
    internal const int WindowMinutes = 15;
    private static readonly int[] BoundsMs =
    [
        25, 50, 100, 250, 500, 1_000, 2_000, 3_000, 5_000, 8_000, 12_000, 20_000, 30_000,
        45_000, 60_000, 90_000, 120_000, 180_000, 300_000, 600_000, 900_000, 1_800_000,
        3_600_000, 7_200_000, 14_400_000, 28_800_000, 86_400_000, int.MaxValue
    ];
    private static readonly int StageCount = Enum.GetValues<DeliveryStage>().Length;
    internal static readonly int OutcomeCount = Enum.GetValues<DeliveryOutcome>().Length;
    internal static readonly int HistogramSize = StageCount * BoundsMs.Length;
    private readonly long _firstMinute = clock.GetUtcNow().ToUnixTimeSeconds() / 60;
    private readonly object _gate = new();
    private readonly Minute[] _minutes = Enumerable.Range(0, WindowMinutes).Select(_ => new Minute()).ToArray();
    private readonly Dictionary<DateOnly, HistoryDay> _history = [];
    private int _waiting;
    private int _running;

    private sealed class Minute
    {
        public long Timestamp { get; set; } = long.MinValue;
        public long[] Outcomes { get; } = new long[OutcomeCount];
        public long[] Histogram { get; } = new long[HistogramSize];
    }

    private sealed class HistoryDay
    {
        internal string Id { get; } = Guid.NewGuid().ToString("N");
        internal DateTimeOffset ObservedAtUtc { get; set; }
        internal long Revision { get; set; }
        internal long SavedRevision { get; set; }
        internal AdminHealthHistoryMetrics Metrics { get; } = new();
    }

    internal static DateOnly BeijingDate(DateTimeOffset utc) => DateOnly.FromDateTime(utc.ToOffset(TimeSpan.FromHours(8)).DateTime);

    internal void Accepted()
    {
        lock (_gate)
        {
            _waiting++;
            var day = RecordHistory(clock.GetUtcNow());
            day.WaitingPeak = Math.Max(day.WaitingPeak, _waiting);
        }
    }

    internal void Observe(DeliveryStage stage, double elapsedMs)
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow();
            var day = RecordHistory(now);
            if (stage == DeliveryStage.Start)
            {
                _waiting--;
                _running++;
                day.RunningPeak = Math.Max(day.RunningPeak, _running);
            }
            var index = Array.BinarySearch(BoundsMs, (int)Math.Min(int.MaxValue, Math.Ceiling(elapsedMs)));
            if (index < 0) index = ~index;
            var bucket = (int)stage * BoundsMs.Length + index;
            CurrentMinute(now).Histogram[bucket]++;
            day.Histogram[bucket]++;
        }
    }

    internal void Finished(bool started, DeliveryOutcome outcome)
    {
        lock (_gate)
        {
            if (started) _running--;
            else _waiting--;
            var now = clock.GetUtcNow();
            CurrentMinute(now).Outcomes[(int)outcome]++;
            RecordHistory(now).Outcomes[(int)outcome]++;
        }
    }

    internal void SampleHistory(DateTimeOffset now, DatabaseHealthDto database, RuntimeHealthDto runtime)
    {
        lock (_gate)
        {
            var day = RecordHistory(now);
            switch (database.Status)
            {
                case "reachable":
                    day.DatabaseReachable++;
                    day.DatabaseElapsedSumMs += database.ElapsedMs.GetValueOrDefault();
                    break;
                case "unavailable": day.DatabaseUnavailable++; break;
                default: day.DatabaseUnconfigured++; break;
            }
            day.RuntimeSamples++;
            day.WaitingPeak = Math.Max(day.WaitingPeak, _waiting);
            day.RunningPeak = Math.Max(day.RunningPeak, _running);
            day.WorkingSetPeakBytes = Math.Max(day.WorkingSetPeakBytes, runtime.WorkingSetBytes);
            day.ManagedMemoryPeakBytes = Math.Max(day.ManagedMemoryPeakBytes, runtime.ManagedMemoryBytes);
            day.ThreadPoolPendingPeak = Math.Max(day.ThreadPoolPendingPeak, runtime.ThreadPoolPendingWorkItems);
        }
    }

    internal AdminHealthHistoryCapture[] CaptureHistory()
    {
        lock (_gate)
        {
            var today = BeijingDate(clock.GetUtcNow());
            foreach (var date in _history.Where(pair => pair.Key != today && pair.Value.Revision == pair.Value.SavedRevision).Select(pair => pair.Key).ToArray())
                _history.Remove(date);
            return _history.Where(pair => pair.Value.Revision != pair.Value.SavedRevision)
                .OrderBy(pair => pair.Key)
                .Select(pair => new AdminHealthHistoryCapture(pair.Value.Id, pair.Key, pair.Value.ObservedAtUtc, pair.Value.Revision, pair.Value.Metrics.Copy()))
                .ToArray();
        }
    }

    internal void AcknowledgeHistory(AdminHealthHistoryCapture saved)
    {
        lock (_gate)
        {
            if (_history.TryGetValue(saved.Date, out var day) && day.Id == saved.Id)
                day.SavedRevision = Math.Max(day.SavedRevision, saved.Revision);
        }
    }

    private AdminHealthHistoryMetrics RecordHistory(DateTimeOffset now)
    {
        var date = BeijingDate(now);
        if (!_history.TryGetValue(date, out var day)) _history[date] = day = new();
        if (now > day.ObservedAtUtc) day.ObservedAtUtc = now;
        day.Revision++;
        return day.Metrics;
    }

    internal DeliveryHealthDto Snapshot()
    {
        lock (_gate)
        {
            var now = clock.GetUtcNow().ToUnixTimeSeconds() / 60;
            var first = Math.Max(Math.Min(_firstMinute, now), now - WindowMinutes + 1);
            var trend = new DeliveryMinuteDto[now - first + 1];
            Span<long> totals = stackalloc long[OutcomeCount];
            Span<long> histogram = stackalloc long[HistogramSize];
            totals.Clear();
            histogram.Clear();
            for (var minute = first; minute <= now; minute++)
            {
                var bucket = _minutes[BucketIndex(minute)];
                var hasData = bucket.Timestamp == minute;
                trend[minute - first] = new(DateTimeOffset.FromUnixTimeSeconds(minute * 60),
                    hasData ? bucket.Outcomes[(int)DeliveryOutcome.Completed] : 0,
                    hasData ? bucket.Outcomes[(int)DeliveryOutcome.Failed] : 0);
                if (!hasData) continue;
                for (var i = 0; i < totals.Length; i++) totals[i] += bucket.Outcomes[i];
                for (var i = 0; i < histogram.Length; i++) histogram[i] += bucket.Histogram[i];
            }
            return new(WindowMinutes, _waiting, _running,
                SummarizeOutcomes(totals),
                Summarize(histogram, DeliveryStage.Start), Summarize(histogram, DeliveryStage.FirstContent),
                Summarize(histogram, DeliveryStage.Completion), trend);
        }
    }

    private Minute CurrentMinute(DateTimeOffset observedAt)
    {
        var now = observedAt.ToUnixTimeSeconds() / 60;
        var minute = _minutes[BucketIndex(now)];
        if (minute.Timestamp != now)
        {
            minute.Timestamp = now;
            Array.Clear(minute.Outcomes);
            Array.Clear(minute.Histogram);
        }
        return minute;
    }

    private static int BucketIndex(long minute) => (int)((minute % WindowMinutes + WindowMinutes) % WindowMinutes);

    internal static DeliveryOutcomesDto SummarizeOutcomes(ReadOnlySpan<long> totals) =>
        new(totals[(int)DeliveryOutcome.Completed], totals[(int)DeliveryOutcome.Failed], totals[(int)DeliveryOutcome.Cancelled],
            totals[(int)DeliveryOutcome.Held], totals[(int)DeliveryOutcome.Steered], totals[(int)DeliveryOutcome.Interrupted]);

    internal static DeliveryLatencyDto Summarize(ReadOnlySpan<long> histogram, DeliveryStage stage)
    {
        var counts = histogram.Slice((int)stage * BoundsMs.Length, BoundsMs.Length);
        long samples = 0;
        foreach (var count in counts) samples += count;
        return samples == 0 ? new(0, null, null, null) :
            new(samples, Percentile(counts, samples, 0.50), Percentile(counts, samples, 0.95), Percentile(counts, samples, 0.99));
    }

    private static int Percentile(ReadOnlySpan<long> counts, long samples, double fraction)
    {
        var rank = (long)Math.Ceiling(samples * fraction);
        for (var i = 0; i < counts.Length; i++)
        {
            rank -= counts[i];
            if (rank <= 0) return BoundsMs[i];
        }
        return BoundsMs[^1];
    }
}
