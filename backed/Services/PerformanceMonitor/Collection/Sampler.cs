using Microsoft.AspNetCore.SignalR;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public class MonitorHub : Hub;

public sealed class Sampler(Storage storage, IHubContext<MonitorHub> hub, MonitorSecrets secrets, ILogger<Sampler> log) : BackgroundService
{
    public static long Now => DateTimeOffset.UtcNow.ToUnixTimeSeconds();
    readonly Dictionary<string, (Task Work, long Started)> jobs = [];
    readonly System.Collections.Concurrent.ConcurrentDictionary<string, Frame> previous = new();
    readonly System.Collections.Concurrent.ConcurrentDictionary<string, int> failures = new();

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        try { await Schedule(ct); }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        finally
        {
            try { await Task.WhenAll(jobs.Values.Select(j => j.Work)); }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        }
    }

    async Task Schedule(CancellationToken ct)
    {
        long cleanup = 0;
        while (!ct.IsCancellationRequested)
        {
            var now = Now;
            var seconds = storage.Seconds;
            Target[] targets;
            try
            {
                if (now >= cleanup) { storage.Clean(now - 7 * 86400); cleanup = now + 3600; }
                var schedule = storage.Schedule();
                targets = schedule.Active;
                foreach (var id in schedule.Changed)
                {
                    failures.TryRemove(id, out _);
                    previous.TryRemove(id, out _);
                    if (jobs.TryGetValue(id, out var running) && !running.Work.IsCompleted)
                        jobs[id] = (running.Work, 0);
                    else jobs.Remove(id);
                }
            }
            catch (Exception ex)
            {
                log.LogError("主库暂不可用 {Type}", ex.GetType().Name);
                await Task.Delay(5000, ct);
                continue;
            }
            foreach (var id in jobs.Keys.Except(targets.Select(t => t.Id)).ToArray())
                if (jobs[id].Work.IsCompleted) { jobs.Remove(id); failures.TryRemove(id, out _); previous.TryRemove(id, out _); }
            foreach (var target in targets)
            {
                if (jobs.TryGetValue(target.Id, out var job) && !job.Work.IsCompleted) continue;
                int delay = seconds << Math.Min(5, failures.GetValueOrDefault(target.Id));
                if (jobs.TryGetValue(target.Id, out job) && now < job.Started + delay) continue;
                var active = CancellationTokenSource.CreateLinkedTokenSource(ct);
                if (target.Id != Demo.Target.Id && !storage.BeginSample(target.Id, active))
                {
                    active.Dispose();
                    continue;
                }
                jobs[target.Id] = (Task.Run(() => Sample(target, now, active)), now);
            }
            var due = now + seconds;
            foreach (var (id, job) in jobs)
            {
                var next = job.Started + (seconds << Math.Min(5, failures.GetValueOrDefault(id)));
                due = Math.Min(due, Math.Max(now + 1, next));
            }
            await storage.Wait((int)Math.Max(100, due * 1000 - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()), ct);
        }
    }

    async Task Sample(Target t, long now, CancellationTokenSource active)
    {
        var ct = active.Token;
        var store = storage.For(t.Id);
        try
        {
            if (t.Id == Demo.Target.Id)
            {
                var anchor = long.Parse(store.Secret(t.Id));
                var last = store.Snapshot(t.Id, now);
                for (long time = Math.Max(last?.At + 5 ?? 0, now - 3600); time <= now && !ct.IsCancellationRequested; time += 5)
                    Demo.Sample(store, time, anchor);
            }
            else
            {
                ct.ThrowIfCancellationRequested();
                await Collect(t, store, ct);
                ct.ThrowIfCancellationRequested();
            }
            await hub.Clients.All.SendAsync("sample", t.Id, ct);
        }
        catch (OperationCanceledException) { /* configuration changed or host stopping */ }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            log.LogError("采样异常 {Target} {Type}", t.Id, ex.GetType().Name);
        }
        finally
        {
            if (t.Id != Demo.Target.Id) storage.EndSample(t.Id);
            active.Dispose();
        }
    }

    async Task Collect(Target t, IStore store, CancellationToken ct)
    {
        Frame frame;
        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
            deadline.CancelAfter(TimeSpan.FromSeconds(8));
            var connection = secrets.Unprotect(store.Secret(t.Id));
            var databases = t.Engine == "SQL Server" ? SqlDatabaseScope.For(t, connection) : null;
            frame = await Collectors.Read(t.Engine, connection, t.Warn, deadline.Token,
                prior: previous.GetValueOrDefault(t.Id), databases: databases, recentInterval: 15);
            failures[t.Id] = 0;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            failures.AddOrUpdate(t.Id, 1, (_, n) => n + 1);
            frame = new(Now, [], ex is UnauthorizedAccessException ? "监控账号权限不足" : "数据中断，请检查连接和权限");
        }
        if (previous.TryGetValue(t.Id, out var last)) frame = Collectors.Rates(frame, last, t.Engine == "Oracle", storage.Seconds);
        frame = storage.Catalog.Resolve(t.Id, frame);
        if (storage.Publish(t, frame)) previous[t.Id] = frame;
    }
}
