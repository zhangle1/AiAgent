namespace AiAgent.Backend.Services.PerformanceMonitor;

public record LogEntry(long At, string Source, string Level, string Message,
    int? DurationMs = null, string? Fingerprint = null, int? Sid = null, string? Wait = null, int? Blocker = null, string? Sql = null, string? Raw = null);
public record LogBatch(List<LogEntry> Logs, List<HostSample> Hosts);
public record DbResource(long At, double? Cpu, double? TotalGb, double? AvailableGb, double? OracleGb, string? Warning);
public record DiagnosticFilter(long From, long To, string? TargetId, string? HostId, string? Source, int MinSeconds);
public record SlowExecution(string Fingerprint, string Sql, int? Sid, long First, long Last, int DurationMs, int Samples,
    string Wait, int? Blocker, string Program, string Source, long? CpuMs = null, long? LogicalReads = null, int? WaitSeconds = null, string? SqlId = null,
    long? Executions = null, double? PeakCpu = null, double? PeakMemoryMb = null, bool Original = false);
public record Evidence(DiagnosticFilter Filter, string? Instance, int Frames, int Failures, int MaxBlocked,
    SlowExecution[] Slow, HostSample[] Hosts, LogEntry[] Logs, string? Engine = null)
{
    [System.Text.Json.Serialization.JsonIgnore]
    public Observations Stats { get; init; } = new();
    public int CacheFailures { get; init; }
    public SqlSummary[] Groups { get; init; } = [];
    public List<DbResource> Resources { get; init; } = [];
}
public record AskRequest(DiagnosticFilter Filter, string Question);
public record SourceInfo(string Id, long First, long Last);
