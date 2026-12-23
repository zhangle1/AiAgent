namespace AiAgent.Backend.Services.PerformanceMonitor;

// All counts here are observations over successful snapshots, not distinct users.
public sealed class Observations
{
    public long? First { get; private set; }
    public long? Last { get; private set; }
    public int ActivePeak { get; private set; }
    public int BlockedPeak { get; private set; }
    public long? BlockedAt { get; private set; }
    public int SlowPeak { get; private set; }
    public int Unknown { get; private set; }
    public int Uncertain { get; private set; }
    public int LongestWait { get; private set; }
    public record Root(long At, Chain Chain, bool Idle, bool HasTransaction);
    public record Wait(int Count, int MaxSeconds);
    public Dictionary<string, Wait> Waits { get; } = new();
    public Dictionary<(int?, int), Root> Roots { get; } = new();

    public void Include(Frame frame, int warn)
    {
        if (frame.Error != null) return;
        First ??= frame.At;
        Last = frame.At;
        var p = frame.Summarize(warn);
        ActivePeak = Math.Max(ActivePeak, p.Active);
        SlowPeak = Math.Max(SlowPeak, p.Slow);
        if (p.Blocked > BlockedPeak) { BlockedPeak = p.Blocked; BlockedAt = p.At; }
        LongestWait = Math.Max(LongestWait, p.Longest);
        foreach (var row in frame.Rows.Where(r => !r.Idle))
        {
            if (row.Seconds == null) Unknown++;
            if (row.Seconds >= warn && !row.Reliable) Uncertain++;
            if (string.IsNullOrWhiteSpace(row.Wait)) continue;
            Waits.TryGetValue(row.Wait, out var prior);
            Waits[row.Wait] = new((prior?.Count ?? 0) + 1, Math.Max(prior?.MaxSeconds ?? 0, row.WaitSeconds));
        }
        foreach (var chain in frame.Chains)
        {
            var key = (chain.RemoteInstance, chain.Root);
            if (Roots.TryGetValue(key, out var prior) &&
                (prior.Chain.Count > chain.Count || prior.Chain.Count == chain.Count && prior.Chain.Longest >= chain.Longest)) continue;
            var source = chain.RemoteInstance == null ? frame.Rows.FirstOrDefault(r => r.Sid == chain.Root) : null;
            Roots[key] = new(frame.At, chain, source?.Idle == true, source?.Transaction == true);
        }
    }
}
