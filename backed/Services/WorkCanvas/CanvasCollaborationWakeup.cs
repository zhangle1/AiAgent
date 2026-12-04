using System.Threading.Channels;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed class CanvasCollaborationWakeup
{
    // A pending notification is enough: the worker always reads current state from SQL.
    private readonly Channel<byte> pending = Channel.CreateBounded<byte>(new BoundedChannelOptions(1) { SingleReader = true });

    internal void Notify() => pending.Writer.TryWrite(0);

    internal async Task WaitAsync(TimeSpan pollInterval, CancellationToken stoppingToken)
    {
        if (pending.Reader.TryRead(out _)) return;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        deadline.CancelAfter(pollInterval);
        try { await pending.Reader.ReadAsync(deadline.Token); }
        catch (OperationCanceledException) when (deadline.IsCancellationRequested) { }
    }
}
