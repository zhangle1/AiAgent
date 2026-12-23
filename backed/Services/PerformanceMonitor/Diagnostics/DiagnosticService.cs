namespace AiAgent.Backend.Services.PerformanceMonitor;

public sealed class DiagnosticService(Storage storage)
{
    public Evidence Query(DiagnosticFilter f, CancellationToken ct, Action<Frame>? export = null)
    {
        if (f is null || f.From <= 0 || f.To < f.From || f.To > Sampler.Now + 86400 || f.To - f.From > 86400 || f.MinSeconds is < 1 or > 86400)
            throw new InvalidDataException("请选择有效时间段（单次最多 24 小时），阈值为 1 至 86400 秒。");
        var target = storage.Targets().FirstOrDefault(t => t.Id == f.TargetId);
        if (!string.IsNullOrEmpty(f.TargetId) && target == null) throw new InvalidDataException("数据库实例不存在。");
        if (target == null && string.IsNullOrEmpty(f.HostId) && string.IsNullOrEmpty(f.Source))
            throw new InvalidDataException("请至少选择一个数据库实例、日志来源或客户端。");
        var store = storage.For(target?.Id ?? "");
        if ((target == Demo.Target && (!string.IsNullOrEmpty(f.Source) || (!string.IsNullOrEmpty(f.HostId) && f.HostId != Demo.Target.HostId)))
           || (f.HostId == Demo.Target.HostId && target != Demo.Target))
            throw new InvalidDataException("演示数据与真实来源不能混合分析。");
        var logs = string.IsNullOrEmpty(f.Source) ? [] : store.Logs(f.Source, f.From, f.To);
        var hosts = string.IsNullOrEmpty(f.HostId) ? [] : store.HostHistory(f.HostId, f.From, f.To);
        int frames = 0, gaps = 0, cacheFailures = 0;
        long lastCacheRead = 0;
        var stats = new Observations();
        var resources = new List<DbResource>();
        var groups = new Dictionary<(string Source, string Id), SqlSummary>();
        SqlSummary Group(string source, string id)
        {
            if (!groups.TryGetValue((source, id), out var group))
            {
                if (groups.Count >= 20000) throw new InvalidDataException("SQL 种类过多，请缩短时段。");
                groups[(source, id)] = group = new(id, source);
            }
            return group;
        }
        var slow = new Dictionary<string, SlowExecution>();
        if (target != null) store.VisitFrames(target.Id, f.From, f.To, frame =>
        {
            if (target.Engine == "Oracle") frame = storage.Catalog.Resolve(target.Id, frame);
            export?.Invoke(frame);
            if (frame.HostCpu != null || frame.HostTotalGb != null || frame.Warning != null || frame.OracleAllocatedGb != null)
                resources.Add(new(frame.At, frame.HostCpu, frame.HostTotalGb, frame.HostFreeGb, frame.OracleAllocatedGb, frame.Warning));
            frames++;
            if (frame.Error != null) { gaps++; return; }
            stats.Include(frame, f.MinSeconds);
            // Multiple frames reuse one cache read. Cache hits have no request identity or SID.
            if (target.Engine == "SQL Server" && frame.RecentSql is { } cache &&
                cache.At > lastCacheRead && cache.At >= f.From && cache.At <= f.To)
            {
                lastCacheRead = cache.At;
                if (cache.Warning != null) cacheFailures++;
                else foreach (var row in cache.Rows)
                {
                    if (row.StartedAt < f.From || row.StartedAt > f.To) continue;
                    var id = (row.Truncated ? "cache-part-" : "cache-") + Collectors.Hash(row.Sql);
                    Group($"{target.Name} / {row.Database}", id).Add(row, cache.At);
                }
            }
            foreach (var row in frame.Rows)
            {
                var source = string.IsNullOrEmpty(row.Database) ? target.Name : $"{target.Name} / {row.Database}";
                if (!row.Idle && row.Fingerprint != "—") Group(source, row.SqlId ?? row.Fingerprint).Add(row, frame.At);
                if (row.Idle || row.Seconds == null) continue;
                string key = row.Database + ":" + (row.Reliable ? row.Key : $"{frame.At}:{row.Key}");
                var ms = (int)Math.Min(int.MaxValue, row.Seconds.Value * 1000L);
                if (slow.TryGetValue(key, out var old))
                    slow[key] = old with
                    {
                        Samples = old.Samples + 1,
                        Last = frame.At,
                        DurationMs = Math.Max(old.DurationMs, ms),
                        Wait = row.Wait == "" ? old.Wait : row.Wait,
                        Blocker = row.Blocker == 0 ? old.Blocker : row.Blocker,
                        Sql = row.Original ? row.Sql : old.Sql,
                        Original = old.Original || row.Original,
                        Executions = row.Executions ?? old.Executions,
                        PeakCpu = SqlSummary.Max(old.PeakCpu, row.CpuPercent),
                        PeakMemoryMb = SqlSummary.Max(old.PeakMemoryMb, row.MemoryMb),
                        CpuMs = row.Cpu,
                        LogicalReads = row.Reads,
                        WaitSeconds = Math.Max(old.WaitSeconds ?? 0, row.WaitSeconds)
                    };
                else if (ms >= f.MinSeconds * 1000)
                    slow[key] = new(row.Fingerprint, row.Sql, row.Sid, frame.At, frame.At, ms, 1, row.Wait, row.Blocker, row.Program, source, row.Cpu, row.Reads, row.WaitSeconds, row.SqlId, row.Executions, row.CpuPercent, row.MemoryMb, row.Original);
                if (slow.Count > 20000) throw new InvalidDataException("执行数过多，请缩短时间段或提高阈值。");
            }
        }, ct);
        foreach (var log in logs.Where(l => l.Fingerprint != null)) Group(log.Source, log.Fingerprint!).Add(log);
        var imported = logs.Where(l => l.Fingerprint != null && l.DurationMs >= f.MinSeconds * 1000)
            .Select(l => new SlowExecution(l.Fingerprint!, l.Sql ?? l.Message, l.Sid, l.At, l.At, l.DurationMs!.Value, 1, l.Wait ?? "", l.Blocker, "", l.Source, Original: l.Raw != null));
        return new(f, target?.Name, frames, gaps, stats.BlockedPeak, slow.Values.Concat(imported).OrderByDescending(s => s.DurationMs).ToArray(), hosts, logs, target?.Engine) { Stats = stats, Resources = resources, CacheFailures = cacheFailures,
            Groups = groups.Values.OrderByDescending(x => x.MaxSeconds ?? x.Cache?.PeakMs / 1000).ToArray() };
    }
}
