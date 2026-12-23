using System.Text;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public sealed class Storage : IDisposable
{
    public IStore Primary { get; }
    public SqlCatalog Catalog { get; } = new();
    readonly Store? simulation;
    public string Provider { get; }
    public IStore For(string id) => id == Demo.Target.Id && simulation != null ? simulation : Primary;
    public Target[] Targets() => [.. Primary.Targets().Where(t => t.Id != Demo.Target.Id),
        .. simulation == null ? Array.Empty<Target>() : new[] { Demo.Target }];

    // Serialize configuration writes with admission and publication of each sample.
    readonly object targetGate = new();
    readonly Dictionary<string, CancellationTokenSource> sampling = [];
    readonly Dictionary<string, CancellationTokenSource> diagnostics = [];

    internal (Target? Target, string? Secret) BeginDiagnosis(string id, CancellationTokenSource source, Func<Target,bool> canRead)
    {
        lock (targetGate)
        {
            var target = Targets().FirstOrDefault(t => t.Id == id);
            if (target == null || !canRead(target) || target.Paused || target.Engine != "SQL Server" ||
                id == Demo.Target.Id || diagnostics.ContainsKey(id)) return (target,null);
            var secret = Primary.Secret(id);
            diagnostics.Add(id,source);
            return (target,secret);
        }
    }

    internal void EndDiagnosis(string id, CancellationTokenSource source)
    {
        lock (targetGate)
            if (diagnostics.GetValueOrDefault(id) == source) diagnostics.Remove(id);
    }
    HashSet<string> enabled = [];

    public Target? SetPaused(string id, bool paused)
    {
        lock (targetGate)
        {
            var target = Primary.Targets().FirstOrDefault(t => t.Id == id && id != Demo.Target.Id);
            if (target == null || target.Paused == paused) return target;
            var next = target with { Paused = paused };
            if (!Primary.Update(next, Primary.Secret(id))) return null;
            Invalidate(id);
            return next;
        }
    }

    public Target? SaveTarget(Target target, string secret, bool adding, string? expectedSecret)
    {
        lock (targetGate)
        {
            if (adding) Primary.Add(target, secret);
            else
            {
                var current = Primary.Targets().FirstOrDefault(t => t.Id == target.Id);
                if (current == null || Primary.Secret(target.Id) != expectedSecret) return null;
                target = target with { Paused = current.Paused };
                if (!Primary.Update(target, secret)) return null;
            }
            Invalidate(target.Id);
            return target;
        }
    }

    public void RemoveTarget(string id)
    {
        lock (targetGate)
        {
            Primary.Remove(id);
            Invalidate(id);
        }
    }

    void Invalidate(string id)
    {
        enabled.Remove(id);
        if (diagnostics.TryGetValue(id, out var diagnosis)) diagnosis.Cancel();
        if (sampling.TryGetValue(id, out var current)) current.Cancel();
        updated.Add(id);
        Wake();
    }

    internal bool BeginSample(string id, CancellationTokenSource token)
    {
        lock (targetGate)
        {
            if (!enabled.Contains(id) || sampling.ContainsKey(id)) return false;
            sampling.Add(id, token);
            return true;
        }
    }

    internal void EndSample(string id)
    {
        lock (targetGate) sampling.Remove(id);
    }

    internal bool Publish(Target target, Frame frame)
    {
        lock (targetGate)
        {
            if (!sampling.TryGetValue(target.Id, out var current) || current.IsCancellationRequested) return false;
            Primary.Append(target, frame);
            return true;
        }
    }

    readonly SemaphoreSlim wake = new(0, 1);
    readonly HashSet<string> updated = [];
    internal (Target[] Active, string[] Changed) Schedule()
    {
        lock (targetGate)
        {
            var targets = Targets().Where(t => !t.Paused).ToArray();
            enabled = targets.Select(t => t.Id).ToHashSet();
            var changed = updated.ToArray();
            updated.Clear();
            return (targets, changed);
        }
    }
    volatile int seconds;
    volatile string platformName;
    public string PlatformName => platformName;
    public void Rename(string name)
    {
        lock (wake)
        {
            Primary.SavePlatformName(name);
            platformName = name;
        }
    }
    public int Seconds => seconds;
    public Task Wait(int milliseconds, CancellationToken ct) => wake.WaitAsync(milliseconds, ct);
    public void Wake() { lock (wake) if (wake.CurrentCount == 0) wake.Release(); }
    public void ChangeInterval(int value)
    {
        lock (wake)
        {
            Primary.SaveInterval(value);
            seconds = value;
            Wake();
        }
    }

    public Storage(IConfiguration config, IWebHostEnvironment env)
    {
        var folder = Path.Combine(env.ContentRootPath, "data", "performance-monitor");
        Directory.CreateDirectory(folder);
        var connection = config.GetConnectionString("PerformanceMonitor");
        var mode = config["PerformanceMonitor:Storage"]?.ToLowerInvariant() ?? "sqlite";
        if (mode is not ("sqlserver" or "oracle" or "sqlite"))
            throw new InvalidOperationException("PerformanceMonitor:Storage must be sqlite, sqlserver, or oracle.");
        if (mode != "sqlite" && string.IsNullOrWhiteSpace(connection))
            throw new InvalidOperationException("Configure ConnectionStrings:PerformanceMonitor for the selected monitor store.");
        Provider = mode switch { "oracle" => "Oracle", "sqlserver" => "SQL Server", _ => "SQLite" };
        Primary = mode switch
        {
            "oracle" => new OracleStore(connection!),
            "sqlserver" => Store.SqlServer(connection!),
            _ => new Store(Path.Combine(folder, "monitor.db"))
        };
        seconds = Primary.SamplingSeconds();
        platformName = Primary.PlatformName() ?? "观脉";
        // Fixtures are opt-in, scoped to the test process and never persisted.
        if (env.IsEnvironment("Testing") && config.GetValue<bool>("PerformanceMonitor:Demo"))
        {
            simulation = new Store(":memory:");
            simulation.Add(Demo.Target, Sampler.Now.ToString());
        }
    }

    public void Clean(long before)
    {
        Primary.Clean(before);
        simulation?.Clean(before);
    }
    public void Dispose()
    {
        simulation?.Dispose();
        Catalog.Dispose();
        Primary.Dispose();
    }
}
