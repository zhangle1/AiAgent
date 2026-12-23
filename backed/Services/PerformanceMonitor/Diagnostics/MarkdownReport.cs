using System.Text;
using System.Text.RegularExpressions;
using static AiAgent.Backend.Services.PerformanceMonitor.Report;
namespace AiAgent.Backend.Services.PerformanceMonitor;

public static class MarkdownReport
{
    public static string Safe(string? input)
    {
        if (string.IsNullOrWhiteSpace(input)) return "—";
        return Regex.Replace(input, @"[\p{C}<>\[\]|*~`\\&]", " ");
    }

    public static void FullText(StringBuilder b, string label, string sql)
    {
        // Indent code literally so quotes, pipes, HTML and backticks survive Markdown rendering.
        b.AppendLine().Append("### ").AppendLine(Safe(label)).AppendLine();
        foreach (var line in sql.ReplaceLineEndings("\n").Split('\n')) b.Append("    ").AppendLine(line);
        b.AppendLine();
    }

    public static string Category(string? program)
    {
        var s = program?.ToLowerInvariant() ?? "";
        if (s.Contains("jobservice")) return "后台作业";
        if (s.Contains("w3wp")) return "IIS";
        if (s.Contains("navicat") || s.Contains("dbeaver") || s.Contains("sqlplus") || s.Contains("sql developer")) return "数据库工具";
        if (s.Contains("jdbc")) return "JDBC";
        if (s.Contains("oracle@") || s.StartsWith("oracle.exe")) return "Oracle 进程";
        return "待核实";
    }

    static void Waits(StringBuilder b, Observations stats)
    {
        if (stats.First == null) { b.AppendLine("缺少有效数据库快照，不能判断是否发生阻塞。"); return; }
        b.AppendLine($"有效观测 {Time(stats.First.Value)} 至 {Time(stats.Last!.Value)}。活动请求峰值 {stats.ActivePeak}，长请求峰值 {stats.SlowPeak}，同时被阻塞峰值 {stats.BlockedPeak}，最长阻塞等待 {stats.LongestWait} 秒。");
        b.AppendLine($"缺少执行时长的观测 {stats.Unknown} 条，无法可靠合并的长请求观测 {stats.Uncertain} 条。");
        if (stats.Waits.Count > 0)
        {
            b.AppendLine("\n### 等待事件\n\n|事件|观测次数|最长等待秒|\n|---|---:|---:|");
            foreach (var (name, w) in stats.Waits.OrderByDescending(x => x.Value.Count).Take(10))
                b.AppendLine($"|{Safe(name)}|{w.Count}|{w.MaxSeconds}|");
        }
        if (stats.Roots.Count > 0)
        {
            b.AppendLine("\n### 阻塞源峰值\n\n|时间|实例 / SID|受阻请求|最长等待秒|线索|\n|---|---|---:|---:|---|");
            foreach (var r in stats.Roots.Values.OrderByDescending(x => x.Chain.Count).Take(20))
                b.AppendLine($"|{Time(r.At)}|{r.Chain.RemoteInstance?.ToString() ?? "本地"} / {r.Chain.Root}|{r.Chain.Count}|{r.Chain.Longest}|{(r.Chain.Cycle ? "循环阻塞" : r.Idle && r.HasTransaction ? "空闲未提交事务" : "复核会话与事务")}|");
        }
    }

    public static string Probe(string name, string engine, IReadOnlyList<ProbeCheck> checks, long at, Frame? snapshot, int warn)
    {
        var b = new StringBuilder($"# {Safe(name)} · {engine} 探测报告\n\n{Time(at)}（北京时间），长请求阈值 {warn} 秒。\n\n|检查项|结果|说明|\n|---|---|---|\n");
        foreach (var c in checks) b.AppendLine($"|{Safe(c.Label)}|{Safe(c.Status)}|{Safe(c.Detail)}|");
        if (snapshot != null)
        {
            b.AppendLine("\n## 当前请求与锁等待\n");
            var stats = new Observations();
            stats.Include(snapshot, warn);
            Waits(b, stats);
            var rows = snapshot.Rows.Where(r => !r.Idle && (r.Seconds >= warn || r.Blocker > 0)).OrderByDescending(r => r.Seconds).Take(50).ToArray();
            if (rows.Length > 0)
            {
                b.AppendLine("\n|数据库|SQL_ID 或指纹|SID|程序类别|已运行秒|等待事件|阻塞 SID|原文状态|\n|---|---|---|---|---:|---|---|---|");
                foreach (var r in rows) b.AppendLine($"|{Safe(r.Database)}|{r.SqlId ?? r.Fingerprint}|{r.Sid}|{Category(r.Program)}|{r.Seconds}|{Safe(r.Wait)}|{(r.Blocker > 0 ? r.Blocker : (int?)null)}|{(r.Original ? "见下方" : "未取得")}|");
                foreach (var r in rows.Where(r => r.Original).DistinctBy(r => r.Fingerprint)) FullText(b, r.SqlId ?? r.Fingerprint, r.Sql);
            }
            if (snapshot.RecentSql is { Rows.Length: > 0 } recent)
            {
                b.AppendLine("\n## 最近已完成 SQL\n");
                b.AppendLine("计划缓存中最近 60 秒内启动且已完成的语句，最多 20 条。执行次数是计划缓存累计值。");
                foreach (var r in recent.Rows)
                    FullText(b, $"{r.Database} · {Time(r.StartedAt)} 开始 · 上次耗时 {r.ElapsedMs} ms · 累计 {r.Executions} 次" +
                        (r.Truncated ? " · 已截断" : ""), r.Sql);
            }
        }
        return b.AppendLine("\n单次探测只反映采样当时的状态。请按报障时间核对历史和业务日志。").ToString();
    }

    public static string History(Evidence data)
    {
        var b = new StringBuilder($"# {Safe(data.Instance ?? data.Filter.Source ?? data.Filter.HostId)} · 性能排查报告\n\n");
        b.AppendLine(Brief(data).Replace("# 性能诊断协作记录", "## 诊断摘要\n"));
        b.AppendLine("## 数据库观测\n");
        Waits(b, data.Stats);
        b.AppendLine("\n## 长 SQL 记录（最长 100 条）\n\n采样时长为已观测下限，导入日志使用其记录的耗时。程序类别仅作定位线索。");
        if (data.Slow.Length > 0)
        {
            b.AppendLine("\n|来源|SQL_ID 或指纹|SID|程序类别|首次达标|末次观测|耗时 ms|样本|等待|阻塞 SID|原文状态|\n|---|---|---|---|---|---|---:|---:|---|---|---|");
            foreach (var s in data.Slow.Take(100)) b.AppendLine($"|{Safe(s.Source)}|{Safe(s.SqlId ?? s.Fingerprint)}|{s.Sid}|{Category(s.Program)}|{Time(s.First)}|{Time(s.Last)}|{s.DurationMs}|{s.Samples}|{Safe(s.Wait)}|{s.Blocker}|{(s.Original ? "见下方" : "旧摘要或未取得")}|");
        }
        else b.AppendLine("\n所选证据中未见达标记录。");
        b.AppendLine("\n## SQL 汇总与原文\n\n|SQL_ID 或指纹|来源|末次缓存执行次数|可识别执行数|最长观测秒|单核 CPU 峰值 %|内存峰值 MB|采样或日志条数|\n|---|---|---:|---:|---:|---:|---:|---:|");
        foreach (var g in data.Groups.Where(g => g.Cache == null)) b.AppendLine($"|{Safe(g.Id)}|{Safe(g.Source)}|{g.Executions}|{g.Observed}|{g.MaxSeconds}|{g.PeakCpu}|{g.PeakMemoryMb}|{g.Samples}|");
        foreach (var g in data.Groups.Where(x => x.Cache == null && x.Original)) FullText(b, g.Id + " · " + g.Source, g.Sql);
        if (data.Groups.Any(g => g.Cache != null))
        {
            b.AppendLine("\n## 已完成 SQL（计划缓存）\n");
            b.AppendLine("按数据库和缓存文本合并。峰值取各次读取中看到的最大耗时，其他指标取最后一次执行。文本可能已参数化或截断。");
            foreach (var g in data.Groups)
            {
                if (g.Cache is not { } c) continue;
                FullText(b, $"{g.Source} · {Time(c.StartedAt)} 开始 · 上次耗时 {c.ElapsedMs} ms · 峰值 {c.PeakMs} ms · CPU {c.CpuMs} ms · 逻辑读 {c.LogicalReads} · 缓存累计 {g.Executions} 次" +
                    (c.Truncated ? " · 已截断" : ""), g.Sql);
            }
        }
        return b.ToString();
    }
}
