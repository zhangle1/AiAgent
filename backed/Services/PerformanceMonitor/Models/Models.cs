namespace AiAgent.Backend.Services.PerformanceMonitor;

public record Target(string Id, string Name, string Engine, string HostId, int Warn = 30, int Critical = 120,
    long? ProjectId = null, string[]? Databases = null, bool Paused = false);
public record RequestRow(int Sid, string Key, string Program, string Sql, string Fingerprint, int? Seconds,
    string Wait, int WaitSeconds, int Blocker, bool Idle, bool Transaction, long? Cpu = null, long? Reads = null,
    bool Reliable = true, int? RemoteInstance = null, string? SessionKey = null, string? SqlId = null,
    long? Executions = null, double? AverageMs = null, double? SqlCpuMs = null, double? MemoryMb = null,
    double? CpuPercent = null, string? Machine = null, string? Username = null, string? PreviousId = null,
    string? PreviousSql = null, bool Original = false, string? Database = null);

public record ProcessInfo(string Name, double Cpu, double MemoryMb, long? Pid = null, long? StartedAt = null,
    long? ReadBytes = null, long? WrittenBytes = null);
public record NetworkInfo(string Name, double Rx, double Tx);
public record HostSample(string HostId, long At, double Interval, double Cpu, double AvailableGb,
    double? DiskMs, ProcessInfo[] Processes, NetworkInfo[] Networks, double? TotalGb = null)
{
    public double Rx => Networks.Sum(n => n.Rx);
    public double Tx => Networks.Sum(n => n.Tx);
}

public record Chain(int Root, int Count, int Longest, bool Cycle, int? RemoteInstance);
public record CompletedSql(string Database, string Sql, long StartedAt, double ElapsedMs, double CpuMs,
    long LogicalReads, long Executions, bool Truncated);
public record RecentSql(long At, CompletedSql[] Rows, string? Warning = null);

public record Frame(long At, RequestRow[] Rows, string? Error = null, Incident[]? OpenEvents = null,
    string? Warning = null, double? HostCpu = null, double? HostTotalGb = null, double? HostFreeGb = null,
    double? OracleAllocatedGb = null, long? CpuAtMs = null, RecentSql? RecentSql = null)
{
    public Chain[] Chains => Diagnosis.Trace(Rows);
    public Point Summarize(int warn) => new(At, Rows.Count(x => !x.Idle), Rows.Count(x => x.Seconds >= warn),
        Rows.Count(x => x.Blocker > 0), Rows.Where(x => x.Blocker > 0).Select(x => x.WaitSeconds).DefaultIfEmpty().Max(), Error);
}
public record Point(long At, int Active, int Slow, int Blocked, int Longest, string? Error,
    double? Cpu = null, double? AvailableGb = null, double? DiskMs = null, double? Rx = null, double? Tx = null);
public record Incident(string Key, string Kind, int Sid, long Start, long Last, int Peak, int Duration,
    int Hits = 1, int Misses = 0, string Status = "ongoing", long? End = null);

public static class Diagnosis
{
    // MARS can have multiple requests per session. Follow one observed blocking edge per SID.
    public static Chain[] Trace(RequestRow[] rows)
    {
        var waits = rows.Where(x => x.Blocker > 0).ToArray();
        var edges = waits.GroupBy(x => x.Sid).ToDictionary(g => g.Key, g => g.First());
        return waits.GroupBy(row =>
        {
            var path = new HashSet<int>();
            var current = row;
            while (current.RemoteInstance == null && edges.TryGetValue(current.Blocker, out var next))
            {
                if (!path.Add(current.Sid))
                {
                    var cycle = new HashSet<int>();
                    while (cycle.Add(current.Sid)) current = edges[current.Blocker];
                    return (Root: cycle.Min(), Cycle: true, Remote: (int?)null);
                }
                current = next;
            }
            return (Root: current.Blocker, Cycle: false, Remote: current.RemoteInstance);
        }).Select(g => new Chain(g.Key.Root, g.Count(), g.Max(x => x.WaitSeconds), g.Key.Cycle, g.Key.Remote))
          .OrderByDescending(x => x.Count).ToArray();
    }

    public static IEnumerable<Incident> Advance(IEnumerable<Incident> previous, Frame frame, int warn)
    {
        var pending = previous.Where(i => i.End == null).ToDictionary(x => x.Key);
        var observations = frame.Rows.Where(x => x.Reliable && x.Seconds >= warn)
            .Select(x => new Incident("sql:" + x.Key, "slow", x.Sid, frame.At, frame.At, 1, x.Seconds!.Value))
            .Concat(frame.Chains.Select(c =>
            {
                var source = frame.Rows.FirstOrDefault(x => x.Sid == c.Root && c.RemoteInstance == null);
                // Track the blocking session across changes of SQL and idle state.
                var id = source?.SessionKey ?? $"{c.RemoteInstance}/{c.Root}";
                return new Incident("block:" + id, "block", c.Root, frame.At, frame.At, c.Count, c.Longest,
                    Hits: c.Count >= 5 ? 1 : 0);
            }));
        if (frame.Error == null)
        {
            foreach (var item in observations.DistinctBy(x => x.Key))
            {
                if (pending.Remove(item.Key, out var old))
                    yield return item with
                    {
                        Start = old.Start,
                        Peak = Math.Max(old.Peak, item.Peak),
                        Hits = item.Hits == 0 ? 0 : old.Hits + 1,
                        Duration = Math.Max(item.Duration, old.Duration)
                    };
                else yield return item;
            }
        }
        foreach (var old in pending.Values)
        {
            if (frame.Error != null) yield return old with { Status = "gap", Hits = 0, Misses = 0 };
            else if (old.Misses == 0) yield return old with { Misses = 1, Hits = 0, Status = "confirming" };
            else yield return old with { Status = "ended", End = frame.At };
        }
    }
}
