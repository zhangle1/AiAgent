using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using AiAgent.Backend.Dtos.Admin;
using AiAgent.Backend.Services.Chat.Orchestration;
using Microsoft.Data.SqlClient;

namespace AiAgent.Backend.Services.Admin;

internal sealed class AdminHealthService(ChatDeliveryHealth delivery, IConfiguration configuration,
    TimeProvider clock, ILogger<AdminHealthService> logger)
{
    private static readonly TimeSpan DatabaseCacheLifetime = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan DatabaseProbeTimeout = TimeSpan.FromSeconds(2);
    private static readonly string Build = typeof(AdminHealthService).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "unknown";

    private readonly object _databaseGate = new();
    private Task<DatabaseHealthDto>? _databaseProbe;

    internal async Task<AdminHealthSnapshotDto> ReadAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var database = await GetDatabaseProbe().WaitAsync(cancellationToken);
        using var process = Process.GetCurrentProcess();
        var now = clock.GetUtcNow();
        var runtime = new RuntimeHealthDto(Build, RuntimeInformation.FrameworkDescription,
            Math.Max(0, (long)(now - new DateTimeOffset(process.StartTime)).TotalSeconds), process.WorkingSet64,
            GC.GetTotalMemory(forceFullCollection: false), Environment.ProcessorCount, ThreadPool.PendingWorkItemCount);
        return new(now, database, delivery.Snapshot(), runtime);
    }

    private Task<DatabaseHealthDto> GetDatabaseProbe()
    {
        lock (_databaseGate)
        {
            if (_databaseProbe is { IsCompleted: false }) return _databaseProbe;
            if (_databaseProbe is { IsCompletedSuccessfully: true })
            {
                var age = clock.GetUtcNow() - _databaseProbe.Result.CheckedAtUtc;
                if (age >= TimeSpan.Zero && age < DatabaseCacheLifetime) return _databaseProbe;
            }
            return _databaseProbe = ProbeDatabaseAsync();
        }
    }

    private async Task<DatabaseHealthDto> ProbeDatabaseAsync()
    {
        var connectionString = configuration.GetConnectionString("Default");
        if (string.IsNullOrWhiteSpace(connectionString)) return new("unconfigured", clock.GetUtcNow(), null);

        var start = Stopwatch.GetTimestamp();
        using var timeout = new CancellationTokenSource(DatabaseProbeTimeout);
        var status = "reachable";
        try
        {
            await using var connection = new SqlConnection(connectionString);
            await connection.OpenAsync(timeout.Token);
            await using var command = connection.CreateCommand();
            command.CommandText = "SELECT 1";
            command.CommandTimeout = (int)DatabaseProbeTimeout.TotalSeconds;
            await command.ExecuteScalarAsync(timeout.Token);
        }
        catch (Exception error) when (error is SqlException or ArgumentException or InvalidOperationException or OperationCanceledException)
        {
            status = "unavailable";
            logger.LogDebug("Admin health database probe failed ({ExceptionType}).", error.GetType().Name);
        }
        return new(status, clock.GetUtcNow(), Math.Round(Stopwatch.GetElapsedTime(start).TotalMilliseconds, 1));
    }
}
