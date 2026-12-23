using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public static class Report
{
    public static string Time(long seconds) => DateTimeOffset.FromUnixTimeSeconds(seconds).ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd HH:mm:ss");
    static string Cell(object? value)
    {
        var text = Convert.ToString(value, CultureInfo.InvariantCulture) ?? "";
        if (text.TrimStart().FirstOrDefault() is '=' or '+' or '-' or '@' || text.StartsWith('\t') || text.StartsWith('\r')) text = "'" + text;
        return "\"" + text.Replace("\"", "\"\"") + "\"";
    }
    static string Row(params object?[] fields) => string.Join(",", fields.Select(Cell));
    static IEnumerable<string> Sql(Evidence data)
    {
        yield return "SQL_ID 或指纹,SQL 原文,缓存执行次数,已运行秒,CPU 峰值 % 单核,内存峰值 MB,程序,来源,会话,首次达标(UTC+8),最后观测(UTC+8),最长耗时ms,采样次数,等待类型,阻塞源,末次CPU累计ms,末次逻辑读累计,最长等待秒,文本状态";
        foreach (var s in data.Slow) yield return Row(s.SqlId ?? s.Fingerprint, s.Sql, s.Executions, s.DurationMs / 1000d, s.PeakCpu, s.PeakMemoryMb, s.Program, s.Source, s.Sid, Time(s.First), Time(s.Last), s.DurationMs, s.Samples, s.Wait, s.Blocker, s.CpuMs, s.LogicalReads, s.WaitSeconds, s.Original ? "原文" : "旧摘要或未取得");
    }
    static IEnumerable<string> Summary(Evidence data)
    {
        yield return "SQL_ID 或指纹,SQL 原文,末次缓存执行次数,区间可识别执行数,最长观测秒,缓存平均耗时ms,CPU 峰值 % 单核,单进程或会话内存峰值 MB,样本或日志条数,无法合并的采样数,阻塞样本,来源,程序,首次观测,末次观测,文本状态,缓存末次开始 UTC+8,缓存末次耗时ms,缓存峰值耗时ms,缓存末次CPU ms,缓存末次逻辑读";
        foreach (var g in data.Groups) yield return Row(g.Id, g.Sql, g.Executions, g.Observed, g.MaxSeconds, g.AvgMs, g.PeakCpu, g.PeakMemoryMb, g.Samples, g.Unidentified, g.Blocked, g.Source, string.Join(" / ", g.Programs), Time(g.First), Time(g.Last), g.Cache != null ? (g.Cache.Truncated ? "缓存已截断" : "缓存文本") : g.Original ? "原文" : "旧摘要或未取得",
            g.Cache == null ? null : Time(g.Cache.StartedAt), g.Cache?.ElapsedMs, g.Cache?.PeakMs, g.Cache?.CpuMs, g.Cache?.LogicalReads);
    }
    public static byte[] Csv(Evidence data) => Encoding.UTF8.GetBytes("\uFEFF" + string.Join("\r\n", Sql(data)));
    public static string Brief(Evidence data)
    {
        var sb = new StringBuilder();
        sb.AppendLine("# 性能诊断协作记录");
        sb.AppendLine($"{Time(data.Filter.From)} 至 {Time(data.Filter.To)}（UTC+8），长 SQL 阈值 {data.Filter.MinSeconds} 秒。");
        sb.AppendLine($"数据库采样 {data.Frames} 次，中断 {data.Failures} 次，最多同时阻塞 {data.MaxBlocked} 个请求。");
        sb.AppendLine($"长 SQL 执行记录 {data.Slow.Length} 条，日志 {data.Logs.Length} 条，错误 {data.Logs.Count(x => x.Level == "ERROR")} 条。");
        var cached = data.Groups.Where(g => g.Cache != null).ToArray();
        if (cached.Length > 0)
            sb.AppendLine($"已完成 SQL 按库和缓存文本合并为 {cached.Length} 组，观测到的最高耗时 {cached.Max(g => g.Cache!.PeakMs)} ms。缓存累计次数不代表区间执行数，缓存记录不计入活动请求和长 SQL。");
        if (data.CacheFailures > 0) sb.AppendLine($"区间内有 {data.CacheFailures} 次计划缓存读取失败，已完成 SQL 可能不完整。");
        foreach (var s in data.Slow.Take(10))
        {
            var during = data.Hosts.Where(h => h.At >= s.First - 10 && h.At <= s.Last).ToArray();
            var cpu = during.Length == 0 ? "无同期主机样本" : $"同期主机 CPU 峰值 {during.Max(h => h.Cpu):F1}%";
            sb.AppendLine($"- {Time(s.First)} 至 {Time(s.Last)}，指纹 {s.Fingerprint}，会话 {s.Sid}，最长 {s.DurationMs} ms，阻塞源 {s.Blocker}，观测 {s.Samples} 次。{cpu}。");
        }
        if (data.Hosts.Length > 0)
        {
            var peak = data.Hosts.MaxBy(h => h.Cpu)!;
            sb.AppendLine($"主机采样 {data.Hosts.Length} 次，CPU 峰值 {peak.Cpu:F1}%（{Time(peak.At)}），最低可用内存 {data.Hosts.Min(h => h.AvailableGb):F2} GB。");
            sb.AppendLine($"接收、发送峰值分别为 {data.Hosts.Max(h => h.Rx):F1} / {data.Hosts.Max(h => h.Tx):F1} Mbps。");
            var processes = peak.Processes.OrderByDescending(p => p.Cpu).Take(5);
            foreach (var p in processes) sb.AppendLine($"- CPU 峰值时进程 PID {p.Pid} 占整机 {p.Cpu:F1}%，内存 {p.MemoryMb:F1} MB。");
        }
        else sb.AppendLine("没有主机样本，不能推断资源瓶颈。");
        sb.AppendLine("请按时间核对长 SQL、阻塞和资源峰值，分别列出证据、可能原因、置信度及下一步只读排查项。仅凭相关性不能确定因果。");
        return sb.ToString();
    }

    public static byte[] Zip(Func<Action<Frame>, Evidence> query)
    {
        using var buffer = new MemoryStream();
        using (var archive = new ZipArchive(buffer, ZipArchiveMode.Create, true))
        {
            StreamWriter File(string name) => new(archive.CreateEntry(name, CompressionLevel.Fastest).Open(), new UTF8Encoding(true));
            Evidence data;
            using (var details = File("database.csv"))
            {
                details.WriteLine("采样时间(UTC+8),采集异常,SQL_ID 或指纹,SQL 原文,缓存执行次数,已执行秒,缓存平均耗时ms,CPU % 单核,进程或会话内存 MB,会话,等待类型,等待秒,阻塞源,程序,客户端,账号,空闲,有事务,CPU累计ms,逻辑读累计,执行标识,缓存 SQL CPU ms,上一条 SQL_ID,上一条 SQL,文本状态,主机 CPU %,主机总内存 GB,主机空闲 GB,数据库");
                int rows = 0;
                data = query(frame =>
                {
                    if (frame.Rows.Length == 0) details.WriteLine(Row(Time(frame.At), frame.Error) + new string(',', 27));
                    foreach (var r in frame.Rows)
                    {
                        if (++rows > 1000000) throw new InvalidDataException("数据库明细超过 100 万行，请缩短导出时间。");
                        details.WriteLine(Row(Time(frame.At), frame.Error ?? frame.Warning, r.SqlId ?? r.Fingerprint, r.Sql, r.Executions, r.Seconds, r.AverageMs, r.CpuPercent, r.MemoryMb,
                            r.Sid, r.Wait, r.WaitSeconds, r.Blocker, r.Program, r.Machine, r.Username, r.Idle, r.Transaction, r.Cpu, r.Reads, r.Key, r.SqlCpuMs, r.PreviousId, r.PreviousSql, r.Original ? "原文" : "旧摘要或未取得", frame.HostCpu, frame.HostTotalGb, frame.HostFreeGb, r.Database));
                    }
                });
            }
            using (var s = File("sql-summary.csv")) foreach (var line in Summary(data)) s.WriteLine(line);
            using (var s = File("database-resources.csv"))
            {
                s.WriteLine("时间 UTC+8,主机 CPU %,主机总内存 GB,空闲内存 GB,Oracle SGA 和 PGA 分配 GB,提示");
                foreach (var h in data.Resources) s.WriteLine(Row(Time(h.At), h.Cpu, h.TotalGb, h.AvailableGb, h.OracleGb, h.Warning));
            }
            using (var s = File("original.log")) foreach (var entry in data.Logs) if (entry.Raw != null) s.WriteLine(entry.Raw);
            using (var s = File("analysis.md")) s.Write(MarkdownReport.History(data));
            using (var s = File("slow-sql.csv")) foreach (var line in Sql(data)) s.WriteLine(line);
            using (var s = File("logs.csv"))
            {
                s.WriteLine("采样时间(UTC+8),来源,级别,日志原文,SQL 原文,耗时ms,SQL指纹,会话,等待,阻塞源");
                foreach (var l in data.Logs) s.WriteLine(Row(Time(l.At), l.Source, l.Level, l.Message, l.Sql, l.DurationMs, l.Fingerprint, l.Sid, l.Wait, l.Blocker));
            }
            using (var s = File("hosts.csv"))
            {
                s.WriteLine("采样时间(UTC+8),主机,间隔秒,CPU%,总内存GB,可用GB,磁盘延迟ms,接收Mbps,发送Mbps");
                foreach (var h in data.Hosts) s.WriteLine(Row(Time(h.At), h.HostId, h.Interval, h.Cpu, h.TotalGb, h.AvailableGb, h.DiskMs, h.Rx, h.Tx));
            }
            using (var s = File("processes.csv"))
            {
                s.WriteLine("采样时间(UTC+8),主机,PID,进程,启动时间(UTC+8),CPU%,内存MB,读取字节,写入字节");
                foreach (var h in data.Hosts) foreach (var p in h.Processes) s.WriteLine(Row(Time(h.At), h.HostId, p.Pid, p.Name, p.StartedAt > 0 ? Time(p.StartedAt.Value) : "", p.Cpu, p.MemoryMb, p.ReadBytes, p.WrittenBytes));
            }
            using (var s = File("networks.csv"))
            {
                s.WriteLine("采样时间(UTC+8),主机,网卡,接收Mbps,发送Mbps");
                foreach (var h in data.Hosts) foreach (var n in h.Networks) s.WriteLine(Row(Time(h.At), h.HostId, n.Name, n.Rx, n.Tx));
            }
            using var manifest = archive.CreateEntry("filter.json").Open();
            JsonSerializer.Serialize(manifest, data.Filter);
        }
        return buffer.ToArray();
    }
}
