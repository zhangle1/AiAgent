using AiAgent.Backend.Services.Chat.Orchestration;

namespace AiAgent.Backend.Services.Admin;

internal sealed class AdminHealthHistoryWorker(AdminHealthService health, ChatDeliveryHealth delivery, AdminHealthHistoryStore store,
    IHostApplicationLifetime lifetime, ILogger<AdminHealthHistoryWorker> logger) : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        BackendStartup.RunAfterListeningAsync(lifetime, CollectAsync, stoppingToken);

    private async Task CollectAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
        do
        {
            try
            {
                var snapshot = await health.ReadAsync(stoppingToken);
                delivery.SampleHistory(snapshot.SampledAtUtc, snapshot.Database, snapshot.Runtime);
                await FlushAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception error)
            {
                logger.LogWarning("System health history flush failed ({ExceptionType}). It will retry on the next sample.", error.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        // Registered ahead of the delivery worker so the host drains deliveries first.
        await base.StopAsync(cancellationToken);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        try { await FlushAsync(deadline.Token); }
        catch (OperationCanceledException) when (deadline.IsCancellationRequested) { }
        catch (Exception error)
        {
            logger.LogWarning("Final system health history flush failed ({ExceptionType}).", error.GetType().Name);
        }
    }

    private async Task FlushAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        foreach (var capture in delivery.CaptureHistory())
        {
            await store.SaveAsync(capture, cancellationToken);
            delivery.AcknowledgeHistory(capture);
        }
    }
}
