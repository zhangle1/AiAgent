using System.Globalization;
using System.Xml;
using System.Xml.Linq;

namespace AiAgent.Backend.Services.PerformanceMonitor;

internal sealed record SlowCall(DateTimeOffset At, string Kind, double DurationMs, long Reads, string Sql);
internal sealed record LockEdge(int Waiter, int Owner, string Resource, string Mode);
internal sealed record LockCycle(DateTimeOffset At, int[] Victims, LockEdge[] Edges);
internal sealed record PlanSample(long Id, long Calls, double AverageMs, DateTimeOffset Last, bool Forced, string[] Operators);
internal sealed record SqlBaseline(long Id, string Sql, long Today, double TodayMs, long Yesterday, double? YesterdayMs,
    List<PlanSample> Plans)
{
    public double? ChangePercent => YesterdayMs > 0 ? (TodayMs / YesterdayMs.Value - 1) * 100 : null;
}
internal sealed record MissingIndex(string Table, string Equality, string Range, string Include, long Hits, double Impact, double Score);
internal sealed record DuplicateIndex(string Table, string First, string Second);
internal sealed record DbaAdvice(string Evidence, string Action);

internal sealed class DbaEvidence
{
    public DateTimeOffset At { get; init; } = DateTimeOffset.UtcNow;
    public List<SlowCall> Slow { get; } = [];
    public List<LockCycle> Deadlocks { get; } = [];
    public List<SqlBaseline> Queries { get; } = [];
    public List<MissingIndex> Missing { get; } = [];
    public List<DuplicateIndex> Duplicates { get; } = [];
    public List<DbaAdvice> Advice { get; } = [];
    public Dictionary<string,string> Warnings { get; } = [];
    public string? SlowSource { get; set; }
    public string? SetupSql { get; set; }
    public bool AiEnabled { get; set; }
    public string? Answer { get; set; }

    internal void Diagnose()
    {
        if (Deadlocks.Count > 0)
            Advice.Add(new($"D1 · 捕获 {Deadlocks.Count} 次死锁", "从受害会话沿等待箭头检查相反的加锁顺序，核对事务边界和访问路径。"));
        foreach (var row in Queries.Where(q => q.ChangePercent >= 30).OrderByDescending(q => (q.TodayMs-q.YesterdayMs)*q.Today).Take(5))
        {
            var hint = row.Plans.Count > 1 ? "存在不同计划，比较算子与各计划均耗时，再核对编译参数。" : "未见第二个计划，先检查数据量、等待和参数差异。";
            if (Math.Min(row.Today,row.Yesterday) < 5) hint = "样本偏少，先扩大观察范围。" + hint;
            Advice.Add(new($"Q{row.Id} · 均耗时上升 {row.ChangePercent:0.#}%（今日 {row.Today} 次，昨日 {row.Yesterday} 次）", hint));
        }
        if (Slow.Count > 0) Advice.Add(new($"S1 · 最慢调用 {Slow[0].DurationMs:N1} ms，逻辑读 {Slow[0].Reads:N0} 页",
            "对照该时刻的阻塞链与计划，区分锁等待和读取量过高。批次耗时不能直接归因于其中某一条语句。"));
        if (Missing.Count > 0) Advice.Add(new($"M1 · 缺失索引候选命中 {Missing[0].Hits:N0} 次", "先与已有索引的前导列比对，在测试环境验证读写成本。"));
        if (Duplicates.Count > 0) Advice.Add(new($"I1 · 发现 {Duplicates.Count} 组同列索引", "检查使用次数、压缩策略和应用中的索引提示，确认依赖后再决定是否合并。"));
    }

    // No server, database, SQL, object names, XML, error details or user-supplied text leave the service.
    internal string Brief() => System.Text.Json.JsonSerializer.Serialize(new {
        unavailable = Warnings.Keys.Where(k => k != "ai"),
        deadlocks = Deadlocks.Count,
        slow = Slow.Take(8).Select((s,i) => new { id = $"S{i+1}", s.DurationMs, s.Reads }),
        queries = Queries.Select(q => new { id = $"Q{q.Id}", q.Today, q.TodayMs, q.Yesterday, q.YesterdayMs,
            plans = q.Plans.Select(p => new { p.Id, p.AverageMs, p.Calls, p.Forced, operators = p.Operators.Length }) }),
        missing = Missing.Take(5).Select((m,i) => new { id = $"M{i+1}", m.Hits, m.Impact }),
        duplicatePairs = Duplicates.Count
    });

    internal static XElement Parse(string xml)
    {
        using var reader = XmlReader.Create(new StringReader(xml), new XmlReaderSettings {
            DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 5 * 1024 * 1024
        });
        return XElement.Load(reader);
    }

    internal static string[] Operators(string xml)
    {
        if (xml.Length == 0) return [];
        try
        {
            return Parse(xml).Descendants().Where(x => x.Name.LocalName == "RelOp")
                .Select(x => (string?)x.Attribute("PhysicalOp") ?? "?").Take(60).ToArray();
        }
        catch (XmlException) { return []; }
    }

    internal void ReadEvents(string xml, bool health, int databaseId, string database, long dropped)
    {
        var ring = Parse(xml);
        if (ring.Name != "RingBufferTarget") throw new XmlException("缺少扩展事件环形缓冲区。");
        var key = health ? "deadlocks" : "slow";
        if ((string?)ring.Attribute("truncated") == "1" || dropped > 0 || Number((string?)ring.Attribute("droppedCount")) > 0)
            Warnings[key] = "事件缓冲区已截断或存在丢失，以下仅为可读部分。";
        foreach (var item in ring.Elements("event"))
        {
            if (!DateTimeOffset.TryParse((string?)item.Attribute("timestamp"), CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal, out var at)) continue;
            var kind = (string?)item.Attribute("name");
            if (health)
            {
                if (kind == "xml_deadlock_report" && item.Descendants("deadlock").FirstOrDefault() is { } graph &&
                    Cycle(graph, at, databaseId) is { } cycle) Deadlocks.Add(cycle);
                continue;
            }
            if (kind is not ("sql_batch_completed" or "rpc_completed")) continue;
            string Value(string name, string tag = "data") => item.Elements(tag)
                .FirstOrDefault(e => (string?)e.Attribute("name") == name)?.Element("value")?.Value ?? "";
            var name = Value("database_name", "action");
            var id = Value("database_id", "action");
            // DBA Dash ring sessions normally capture database_id only. Reject conflicting fields.
            if ((name.Length == 0 && id.Length == 0) || (name.Length > 0 && name != database) ||
                (id.Length > 0 && Number(id) != databaseId)) continue;
            var sql = Value(kind == "rpc_completed" ? "statement" : "batch_text");
            if (sql.Contains(Collectors.MonitorTag.Trim(), StringComparison.Ordinal)) continue;
            Slow.Add(new(at, kind, Number(Value("duration")) / 1000d, Number(Value("logical_reads")), sql[..Math.Min(2048,sql.Length)]));
        }
        if (health) Deadlocks.Sort((a,b) => b.At.CompareTo(a.At));
        else Slow.Sort((a,b) => b.DurationMs.CompareTo(a.DurationMs));
        if (Slow.Count > 100) { Slow.RemoveRange(100,Slow.Count-100); Warnings.TryAdd("slow","缓冲区内符合条件的调用超过 100 条，仅展示可读事件中最慢的 100 条。"); }
        if (Deadlocks.Count > 20) { Deadlocks.RemoveRange(20,Deadlocks.Count-20); Warnings["deadlocks"] = "仅展示可读事件中最近 20 次死锁。"; }
    }

    static long Number(string? text) => long.TryParse(text, out var n) ? n : 0;
    static LockCycle? Cycle(XElement graph, DateTimeOffset at, int db)
    {
        var processes = graph.Element("process-list")?.Elements("process").ToArray() ?? [];
        var resources = graph.Element("resource-list")?.Elements().ToArray() ?? [];
        // Fail closed for cross-database graphs, including graphs with an unknown process context.
        if (processes.Length is < 2 or > 64 || resources.Length > 128 ||
            processes.Any(p => Number((string?)p.Attribute("currentdb")) != db) ||
            resources.Any(r => r.Attribute("dbid") != null && Number((string?)r.Attribute("dbid")) != db)) return null;
        int Spid(XElement e) => (int)Number((string?)processes.FirstOrDefault(p =>
            p.Attribute("id") != null && (string?)p.Attribute("id") == (string?)e.Attribute("id"))?.Attribute("spid"));
        var victims = graph.Descendants("victimProcess").Select(Spid).Where(n => n > 0).Distinct().ToArray();
        var edges = (from r in resources
                     from w in r.Descendants("waiter")
                     from o in r.Descendants("owner")
                     let waiter = Spid(w) let owner = Spid(o)
                     where waiter > 0 && owner > 0
                     select new LockEdge(waiter, owner, r.Name.LocalName, (string?)w.Attribute("mode") ?? "")).Distinct().Take(64).ToArray();
        return edges.Length == 0 ? null : new(at,victims,edges);
    }
}
