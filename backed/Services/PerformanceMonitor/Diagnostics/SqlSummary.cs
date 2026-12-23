namespace AiAgent.Backend.Services.PerformanceMonitor;

public record CacheMetrics(string Database, long StartedAt, double ElapsedMs, double PeakMs,
    double CpuMs, long LogicalReads, bool Truncated);

public sealed class SqlSummary(string id, string source)
{
    public string Id { get; } = id;
    public string Source { get; } = source;
    public string Sql { get; private set; } = "";
    public bool Original { get; private set; }
    public long? Executions { get; private set; }
    public int Observed { get; private set; }
    public int Samples { get; private set; }
    public int Unidentified { get; private set; }
    public double? MaxSeconds { get; private set; }
    public double? AvgMs { get; private set; }
    public double? PeakCpu { get; private set; }
    public double? PeakMemoryMb { get; private set; }
    public int Blocked { get; private set; }
    public long First { get; private set; }
    public long Last { get; private set; }
    public HashSet<string> Programs { get; } = [];
    readonly HashSet<string> keys = [];
    public static double? Max(double? a, double? b) => a == null ? b : b == null ? a : Math.Max(a.Value, b.Value);

    public CacheMetrics? Cache { get; private set; }

    public void Add(CompletedSql row, long readAt)
    {
        // One observation per cache read, even when several plans share the displayed text.
        if (Samples == 0) First = readAt;
        if (Last != readAt) Samples++;
        Last = readAt;
        Sql = row.Sql;
        Original = !row.Truncated;
        var peak = Math.Max(Cache?.PeakMs ?? 0, row.ElapsedMs);
        if (Cache != null && Cache.StartedAt > row.StartedAt)
        {
            Cache = Cache with { PeakMs = peak };
            return;
        }
        Executions = row.Executions;
        Cache = new(row.Database, row.StartedAt, row.ElapsedMs, peak, row.CpuMs, row.LogicalReads, row.Truncated);
    }

    public void Add(RequestRow r, long at)
    {
        if (Samples++ == 0) First = at;
        Last = at;
        if (!r.Reliable) Unidentified++;
        else if (keys.Add(r.Key)) Observed++;
        if (r.Blocker > 0) Blocked++;
        if (r.Original || Sql == "") Sql = r.Sql;
        Original |= r.Original;
        if (r.Executions != null) { Executions = r.Executions; AvgMs = r.AverageMs; }
        MaxSeconds = Max(MaxSeconds, r.Seconds);
        PeakCpu = Max(PeakCpu, r.CpuPercent);
        PeakMemoryMb = Max(PeakMemoryMb, r.MemoryMb);
        if (r.Program != "") Programs.Add(r.Program);
    }

    public void Add(LogEntry l)
    {
        if (Samples++ == 0) First = l.At;
        Last = l.At;
        Sql = l.Sql ?? "";
        Original = l.Raw != null;
        if (l.Blocker > 0) Blocked++;
        MaxSeconds = Max(MaxSeconds, l.DurationMs / 1000d);
    }
}
