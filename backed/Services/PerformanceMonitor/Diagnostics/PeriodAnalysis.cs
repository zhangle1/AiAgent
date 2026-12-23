using System.Globalization;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public record PeriodRequest(string TargetId, string Period, string Date, string Source = "platform", int StartHour = 0, int EndHour = 24)
{
    public (DateTime Start, DateTime End) Range()
    {
        var format = Period switch { "year" => "yyyy", "month" => "yyyy-MM", "day" => "yyyy-MM-dd", _ => throw new InvalidDataException("请选择日、月或年。") };
        if (!DateTime.TryParseExact(Date, format, CultureInfo.InvariantCulture, DateTimeStyles.None, out var d)
            || d.Year is < 2000 or > 2100 || StartHour < 0 || EndHour > 24 || StartHour >= EndHour ||
            (Period != "day" && (StartHour != 0 || EndHour != 24)) || Source is not ("platform" or "awr"))
            throw new InvalidDataException("请检查日期、数据来源和小时范围。");
        return Period switch { "year" => (d, d.AddYears(1)), "month" => (d, d.AddMonths(1)), _ => (d.AddHours(StartHour), d.AddHours(EndHour)) };
    }
    public string Label(DateTime d) => d.ToString(Period switch { "year" => "yyyy-MM", "month" => "yyyy-MM-dd", _ => "yyyy-MM-dd HH:00" }, CultureInfo.InvariantCulture);
}

public record SqlCost(string SqlId, decimal Cpu, decimal Elapsed, long Executions, long Reads, decimal? Share, int Plans, string Category)
{
    public decimal? AvgMs => Executions > 0 ? Elapsed * 1000 / Executions : null;
    public decimal? CpuMs => Executions > 0 ? Cpu * 1000 / Executions : null;
    public decimal? AvgReads => Executions > 0 ? (decimal)Reads / Executions : null;
}
public record Ranking(string Name, SqlCost[] Rows);
public record LongRun(string SqlId, int Instance, int Sid, string Started, string Last, int Seconds, int Samples, int Cpu, int Waits, int DbLink, string Event, int? Blocker, string Category, double? PgaMb = null, string? Program = null);
public class TimeBucket(string label, int hours)
{
    public string Label { get; } = label;
    public int Hours { get; } = hours;
    public int Covered { get; set; }
    public int Samples { get; set; }
    public int Gaps { get; set; }
    public int? Active { get; set; }
    public int? Slow { get; set; }
    public int? Blocked { get; set; }
    public int? Longest { get; set; }
    public decimal? HostAvg { get; set; }
    public decimal? HostPeak { get; set; }
    public decimal? SqlCpu { get; set; }
    public decimal? Elapsed { get; set; }
    public int? BlockedSamples { get; set; }
    public string? MainBlock { get; set; }
    public int? IoSamples { get; set; }
    public int? LinkSamples { get; set; }
    public List<SqlCost> Top { get; } = [];
    public List<LongRun> Runs { get; } = [];
    public List<string> Windows { get; } = [];
}

public class PeriodAnalysis(Target target, PeriodRequest request)
{
    public PeriodRequest Filter { get; } = request;
    public string Name { get; } = target.Name;
    public string PlatformName { get; init; } = "观脉";
    public int Warn { get; } = target.Warn;
    public string From => Start.ToString("yyyy-MM-dd HH:mm");
    public string To => End.ToString("yyyy-MM-dd HH:mm");
    internal DateTime Start { get; } = request.Range().Start;
    internal DateTime End { get; } = request.Range().End;
    public List<TimeBucket> Buckets { get; } = [];
    public List<string> Notes { get; } = [];
    public List<Ranking> Ranks { get; } = [];
    public List<LongRun> LongestRuns { get; } = [];
    public Dictionary<string, string> Texts { get; } = new();
    public string Markdown => PeriodMarkdown.Render(this);
    internal static long Epoch(DateTime t) => new DateTimeOffset(t, TimeSpan.FromHours(8)).ToUnixTimeSeconds();

    public void Initialize()
    {
        for (var d = Start; d < End;)
        {
            var next = Filter.Period switch { "year" => d.AddMonths(1), "month" => d.AddDays(1), _ => d.AddHours(1) };
            Buckets.Add(new(Filter.Label(d), (int)(next - d).TotalHours));
            d = next;
        }
    }

    public void Platform(IStore store, CancellationToken ct)
    {
        Notes.Add($"{PlatformName}分钟汇总保留 400 天。覆盖按有成功采样的分钟统计，失败次数不包含停采。明细保留 7 天。");
        var byLabel = Buckets.ToDictionary(x => x.Label);
        foreach (var r in store.Hourly(Filter.TargetId, Epoch(Start), Epoch(End), ct))
        {
            var d = DateTimeOffset.FromUnixTimeSeconds(r.At).ToOffset(TimeSpan.FromHours(8)).DateTime;
            var b = byLabel[Filter.Label(d)];
            b.Gaps += r.Gaps;
            b.Samples += r.Valid;
            b.Covered += r.Minutes;
            if (r.Valid == 0) continue;
            b.Active = Math.Max(b.Active ?? 0, r.Active);
            b.Slow = Math.Max(b.Slow ?? 0, r.Slow);
            b.Blocked = Math.Max(b.Blocked ?? 0, r.Blocked);
            b.Longest = Math.Max(b.Longest ?? 0, r.Longest);
        }
    }

    public void Rank(List<SqlCost> costs)
    {
        void Add(string name, Func<SqlCost, decimal?> metric) => Ranks.Add(new(name, costs.Where(x => metric(x) > 0)
            .OrderByDescending(metric).ThenBy(x => x.SqlId, StringComparer.Ordinal).Take(50).ToArray()));
        Add("累计 CPU", x => x.Cpu);
        Add("执行次数", x => x.Executions);
        Add("逻辑读", x => x.Reads);
        Add("累计耗时", x => x.Elapsed);
        Add("平均耗时", x => x.AvgMs);
        Add("平均 CPU", x => x.CpuMs);
        Add("平均逻辑读", x => x.AvgReads);
    }

    public static async Task<PeriodAnalysis> Query(PeriodRequest f, Storage storage, MonitorSecrets secrets, CancellationToken ct)
    {
        var t = storage.Targets().FirstOrDefault(x => x.Id == f.TargetId) ?? throw new InvalidDataException("请选择已接入的数据库。");
        var result = new PeriodAnalysis(t, f) { PlatformName = storage.PlatformName };
        result.Initialize();
        if (f.Source == "platform") result.Platform(storage.For(t.Id), ct);
        else
        {
            if (t.Engine != "Oracle" || t.Id == Demo.Target.Id) throw new InvalidDataException("仅支持已授权的 Oracle 实例。");
            try { await OracleHistory.Read(result, secrets.Unprotect(storage.Primary.Secret(t.Id)), ct, storage.Catalog); }
            catch (Exception ex) when (ex is not InvalidDataException && !ct.IsCancellationRequested)
            {
                throw new InvalidDataException(DatabaseProbe.Failure(ex));
            }
        }
        return result;
    }
}

public sealed partial class Store
{
    public record Hour(long At, int Active, int Slow, int Blocked, int Longest, int Valid, int Gaps, int Minutes);
    public List<Hour> Hourly(string id, long start, long end, CancellationToken ct)
    {
        var rows = new List<Hour>();
        lock (gate)
        {
            using var r = db.Ado.GetDataReader($"""
                SELECT t/3600,MAX(active),MAX(slow),MAX(blocked),MAX(longest),
                       SUM(samples-gaps),SUM(gaps),SUM(CASE WHEN samples>gaps THEN 1 ELSE 0 END)
                FROM {Prefix}minutes WHERE id=@id AND t>=@start AND t<@end GROUP BY t/3600 ORDER BY t/3600
                """, new { id, start, end });
            while (r.Read())
            {
                ct.ThrowIfCancellationRequested();
                int I(int i) => Convert.ToInt32(r[i]);
                rows.Add(new(Convert.ToInt64(r[0]) * 3600, I(1), I(2), I(3), I(4), I(5), I(6), I(7)));
            }
        }
        return rows;
    }
}
