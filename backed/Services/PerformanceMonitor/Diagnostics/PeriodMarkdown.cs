using System.Text;
using static AiAgent.Backend.Services.PerformanceMonitor.MarkdownReport;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public static class PeriodMarkdown
{
    static string N(decimal? value) => value?.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture) ?? "—";
    public static string Render(PeriodAnalysis p)
    {
        var awr = p.Filter.Source == "awr";
        var b = new StringBuilder($"# {Safe(p.Name)} · {p.Filter.Date} 性能时段分析\n\n");
        b.AppendLine($"{p.From} 至 {p.To}（北京时间，结束时间不含），来源为 {(awr ? "Oracle AWR / ASH，全库已捕获 SQL" : Safe(p.PlatformName) + "采样")}，长请求阈值 {p.Warn} 秒。");
        b.AppendLine("\n## 重点时段\n");
        void Peak(string name, Func<TimeBucket, decimal?> metric, string unit)
        {
            var peak = p.Buckets.Where(x => metric(x) > 0).MaxBy(metric);
            if (peak != null) b.AppendLine($"- {peak.Label} 起的时段，{name}达到 {N(metric(peak))}{unit}。");
        }
        if (awr)
        {
            Peak("主机 CPU 峰值", x => x.HostPeak, "%");
            Peak("SQL 累计 CPU", x => x.SqlCpu, " 秒");
            Peak("SQL 累计耗时", x => x.Elapsed, " 秒");
            Peak("前台阻塞样本数", x => x.BlockedSamples, " 条");
            Peak("用户 I/O 等待样本数", x => x.IoSamples, " 条");
            Peak("跨库等待样本数", x => x.LinkSamples, " 条");
            var leader = p.Ranks.FirstOrDefault()?.Rows.FirstOrDefault();
            if (leader != null) b.AppendLine($"- 区间 CPU 第一名 {leader.SqlId} 使用 {N(leader.Cpu)} 秒，占已捕获 SQL 的 {N(leader.Share)}%。执行增量 {leader.Executions} 次，逻辑读 {leader.Reads} 次。");
            var longest = p.LongestRuns.FirstOrDefault();
            if (longest != null) b.AppendLine($"- 最长观测为 {longest.SqlId}，{longest.Started} 至 {longest.Last}，至少 {longest.Seconds} 秒。所选区间内共 {longest.Samples} 个样本，其中 CPU {longest.Cpu} 个，等待 {longest.Waits} 个。");
        }
        else
        {
            Peak("同时阻塞请求数", x => x.Blocked, " 个");
            Peak("同时长请求数", x => x.Slow, " 个");
            Peak("阻塞等待", x => x.Longest, " 秒");
        }
        foreach (var note in p.Notes) b.AppendLine("- " + note);
        b.AppendLine("- 空白或 — 表示未取得对应证据。资源高峰只作排查线索，请对照报障时间和业务日志。");
        b.AppendLine("\n## 分时对照\n");
        if (!awr)
        {
            b.AppendLine("|时段起点|覆盖分钟 / 应有|成功 / 失败样本|活动峰值|长请求峰值|阻塞峰值|最长阻塞等待秒|\n|---|---|---|---:|---:|---:|---:|");
            foreach (var x in p.Buckets) b.AppendLine($"|{x.Label}|{x.Covered} / {x.Hours * 60}|{x.Samples} / {x.Gaps}|{N(x.Active)}|{N(x.Slow)}|{N(x.Blocked)}|{N(x.Longest)}|");
            return b.ToString();
        }
        b.AppendLine("|时段起点|覆盖小时 / 应有|主机 CPU 均值 / 峰值 (%)|SQL CPU 秒|SQL 耗时秒|前三 SQL_ID 和 CPU 秒|\n|---|---|---|---:|---:|---|");
        foreach (var x in p.Buckets) b.AppendLine($"|{x.Label}|{x.Covered} / {x.Hours}|{N(x.HostAvg)} / {N(x.HostPeak)}|{N(x.SqlCpu)}|{N(x.Elapsed)}|{string.Join("、", x.Top.Select(s => $"{s.SqlId} · {N(s.Cpu)}"))}|");
        b.AppendLine("\n主机 CPU 均值按指标样本数加权，窗口可能重叠。SQL 来自快照增量，包含并行工作，累计耗时不能直接代表用户等待。CPU 占比的分母为同期全部已捕获 SQL 的 CPU。各榜不能相加，执行增量为零时不计算均值。类别按模块或程序推测。");
        if (p.Filter.Period == "day")
        {
            b.AppendLine("\n## ASH 单次长执行\n\n仅统计有执行标识的前台会话，排除并行从进程。每小时最长 50 条。观测下限从实际开始算至该小时最后样本，跨小时不要累加。CPU、等待、跨库列为样本数。");
            b.AppendLine("\n### 前台等待样本（含短执行）\n\n阻塞只统计等待中且阻塞源有效的样本。受阻语句与持锁语句需分开核实。\n\n|时段起点|阻塞|用户 I/O|跨库|样本最多的阻塞组合|\n|---|---:|---:|---:|---|");
            foreach (var x in p.Buckets) b.AppendLine($"|{x.Label}|{N(x.BlockedSamples)}|{N(x.IoSamples)}|{N(x.LinkSamples)}|{Safe(x.MainBlock)}|");
            void Runs(string label, List<LongRun> runs)
            {
                b.AppendLine($"\n### {label}\n\n|类别|SQL_ID|实例 / SID|执行开始|末次观测|下限秒|样本|CPU|等待|跨库|末次事件|末次阻塞 SID|PGA 峰值 MB|程序|\n|---|---|---|---|---|---:|---:|---:|---:|---:|---|---|---:|---|");
                foreach (var r in runs) b.AppendLine($"|{r.Category}|{r.SqlId}|{r.Instance} / {r.Sid}|{r.Started}|{r.Last}|{r.Seconds}|{r.Samples}|{r.Cpu}|{r.Waits}|{r.DbLink}|{Safe(r.Event)}|{r.Blocker}|{r.PgaMb}|{Safe(r.Program)}|");
            }
            if (p.LongestRuns.Count > 0 && p.Buckets.Count > 1) Runs("所选区间最长 50 次执行（跨小时去重）", p.LongestRuns);
            foreach (var x in p.Buckets.Where(x => x.Runs.Count > 0)) Runs(x.Label, x.Runs);
            if (!p.Buckets.Any(x => x.Runs.Count > 0)) b.AppendLine("\n未取得达标的历史 ASH 样本。");
            b.AppendLine("\n## 快照边界\n");
            foreach (var x in p.Buckets) foreach (var w in x.Windows) b.AppendLine($"- {x.Label} · {w}");
        }
        foreach (var rank in p.Ranks)
        {
            b.AppendLine($"\n## 所选区间 · {rank.Name} Top 50\n\n|排名|SQL_ID|类别|CPU 秒|CPU 占比 %|耗时秒|执行次数|逻辑读|平均耗时 ms|平均 CPU ms|平均逻辑读|计划数|\n|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
            int i = 0;
            foreach (var s in rank.Rows) b.AppendLine($"|{++i}|{s.SqlId}|{s.Category}|{N(s.Cpu)}|{N(s.Share)}|{N(s.Elapsed)}|{s.Executions}|{s.Reads}|{N(s.AvgMs)}|{N(s.CpuMs)}|{N(s.AvgReads)}|{s.Plans}|");
        }
        if (p.Texts.Count > 0) b.AppendLine("\n## SQL 原文（按 SQL_ID 去重）");
        foreach (var (id, sql) in p.Texts.OrderBy(k => k.Key)) FullText(b, id, sql);
        return b.ToString();
    }
}
