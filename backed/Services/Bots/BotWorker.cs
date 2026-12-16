namespace AiAgent.Backend.Services.Bots;

public sealed class BotWorker(BotService bots, ILogger<BotWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await Task.Yield();
        var pending = new List<Task>();
        var recovered = false;
        var nextCheck = DateTime.MinValue;
        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    if (!recovered) { bots.Recover(); recovered = true; }
                    if (DateTime.UtcNow >= nextCheck)
                    {
                        nextCheck = DateTime.UtcNow.AddMinutes(1);
                        bots.RunSchedules(DateTime.UtcNow);
                    }
                    foreach (var done in pending.Where(t => t.IsCompleted).ToArray())
                    {
                        pending.Remove(done);
                        await done;
                    }
                    while (pending.Count < 4 && bots.Claim() is { } turn)
                    {
                        // SqlSugarScope keeps connections in the ambient execution context.
                        // Give every member a fresh scope independent of the dequeue loop.
                        using (ExecutionContext.SuppressFlow())
                            pending.Add(Task.Run(() => bots.Execute(turn, stoppingToken), CancellationToken.None));
                    }
                    if (pending.Count >= 4) await Task.WhenAny(pending);
                    else await bots.Signal.WaitAsync(TimeSpan.FromSeconds(10), stoppingToken);
                }
                catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
                {
                    logger.LogError("Bot queue error ({Kind})", ex.GetType().Name);
                    await Task.Delay(3000, stoppingToken);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
        finally { await Task.WhenAll(pending); }
    }
}
