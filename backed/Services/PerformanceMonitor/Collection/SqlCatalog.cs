using Microsoft.Extensions.Caching.Memory;
namespace AiAgent.Backend.Services.PerformanceMonitor;

// Resolve old SQL_IDs only within the same target. Never copy present-day metrics into history.
public sealed class SqlCatalog : IDisposable
{
    readonly MemoryCache cache = new(new MemoryCacheOptions { SizeLimit = 32 * 1024 * 1024 });
    public void Remember(string target, string id, string text)
    {
        if (text.Length == 0 || cache.TryGetValue((target, id), out _)) return;
        cache.Set((target, id), text, new MemoryCacheEntryOptions { Size = text.Length * 2L + 120, SlidingExpiration = TimeSpan.FromMinutes(45) });
    }
    public string? Find(string target, string id) => cache.Get<string>((target, id));
    public Frame Resolve(string target, Frame frame)
    {
        foreach (var row in frame.Rows)
        {
            if (row.Original && row.SqlId != null) Remember(target, row.SqlId, row.Sql);
            if (row.PreviousId != null && row.PreviousSql != null) Remember(target, row.PreviousId, row.PreviousSql);
        }
        return frame with
        {
            Rows = frame.Rows.Select(r => !r.Original && r.SqlId != null && Find(target, r.SqlId) is { } sql
            ? r with { Sql = sql, Original = true } : r).ToArray()
        };
    }
    public void Dispose() => cache.Dispose();
}
