namespace AiAgent.Backend.Services;

internal static class BackendStartup
{
    public static Task RunAfterListeningAsync(IHostApplicationLifetime lifetime, Func<CancellationToken, Task> work, CancellationToken stoppingToken)
    {
        // SqlSugarScope resolves connections from the logical context. Start each worker
        // outside Program's context so their first scans cannot share its SQL client.
        using (ExecutionContext.SuppressFlow())
            return Task.Run(() => WaitAndRunAsync(lifetime, work, stoppingToken));
    }

    private static async Task WaitAndRunAsync(IHostApplicationLifetime lifetime, Func<CancellationToken, Task> work, CancellationToken stoppingToken)
    {
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var registration = lifetime.ApplicationStarted.Register(() => started.TrySetResult());
        try
        {
            await started.Task.WaitAsync(stoppingToken);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            return;
        }
        if (!stoppingToken.IsCancellationRequested) await work(stoppingToken);
    }
}
