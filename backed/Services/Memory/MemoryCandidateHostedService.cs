namespace AiAgent.Backend.Services.Memory;

/// <summary>
/// 对闲置会话进行低频、限量的候选记忆提炼。失败只保留原始观察，下一轮可重试。
/// </summary>
public sealed class MemoryCandidateHostedService(IMemoryCandidateService candidates, IHostApplicationLifetime lifetime,
    ILogger<MemoryCandidateHostedService> logger) : BackgroundService
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromMinutes(10);
    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        BackendStartup.RunAfterListeningAsync(lifetime, RunAsync, stoppingToken);

    private async Task RunAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(PollInterval);
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await candidates.ProcessIdleSessionsAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Idle memory candidate consolidation failed.");
            }

            try
            {
                if (!await timer.WaitForNextTickAsync(stoppingToken)) return;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
        }
    }
}
