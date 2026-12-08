using System.Diagnostics;
using System.Threading.Channels;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat.Agentic;
using AiAgent.Backend.Services.WorkCanvas;

namespace AiAgent.Backend.Services.Chat.Orchestration;

/// <summary>Owns ordinary web deliveries for the lifetime of the API host. The transport owns only a reader.</summary>
internal sealed class ChatDeliveryWorker(IServiceScopeFactory scopes, ChatDeliveryService deliveries,
    ILogger<ChatDeliveryWorker> logger, ChatDeliveryHealth health) : BackgroundService
{
    private static readonly TimeSpan HeartbeatInterval = TimeSpan.FromSeconds(15);
    private sealed class ObservationInterruptedException : Exception;

    private sealed record Submission(AuthenticatedUser User, ChatCompleteRequest Request, ChatDebugTrace? Trace,
        ChatDeliveryService.Reservation Reservation, ChatDeliveryProbe? Probe, Channel<AgentStreamEvent> Events);

    private readonly Channel<Submission> _incoming = Channel.CreateBounded<Submission>(
        new BoundedChannelOptions(256) { SingleReader = true });

    public async Task SubmitAndObserveAsync(AuthenticatedUser user, ChatCompleteRequest request, ChatDebugTrace? trace,
        AgentStreamEventHandler send, CancellationToken connection)
    {
        var start = Stopwatch.GetTimestamp();
        var reservation = await deliveries.ReserveAsync(user, request, canPrepare: true, connection)
            ?? throw new InvalidOperationException("A background submission requires a delivery.");
        var canvas = request.CommandId?.StartsWith(ChatCommandStore.CanvasCollaborationCommandPrefix, StringComparison.Ordinal) == true;
        if (canvas && !request.RecoverOnly && !request.ResumeQueued) CanvasCollaborationMetrics.Submitted(reservation.Owner);
        var probe = ChatDeliveryProbe.Create(start, reservation.Owner, request.DebugTrace ? trace : null, health, canvas);
        var events = Channel.CreateBounded<AgentStreamEvent>(256);
        var submission = new Submission(user, request, trace, reservation, probe, events);
        probe?.Observe("delivery_accepted");
        events.Writer.TryWrite(reservation.Receipt());
        // Once acknowledged in the database, even a disconnect during channel backpressure
        // must leave scheduling under host ownership. The receipt is readable immediately.
        var scheduling = ScheduleAsync(submission);
        try
        {
            if (request.TransportHeartbeat)
                await ObserveWithHeartbeatAsync(events.Reader, send, HeartbeatInterval, connection);
            else
                await foreach (var value in events.Reader.ReadAllAsync(connection)) await send(value, connection);
        }
        catch (ObservationInterruptedException)
        {
            // An incomplete transport stream triggers read-only recovery of this command.
        }
        finally
        {
            // Finishing the reader never revokes the execution lease.
            events.Writer.TryComplete();
            await scheduling;
        }
    }

    internal static async Task ObserveWithHeartbeatAsync(ChannelReader<AgentStreamEvent> events, AgentStreamEventHandler send,
        TimeSpan interval, CancellationToken connection)
    {
        using var timer = new PeriodicTimer(interval);
        var lastSent = Stopwatch.GetTimestamp();
        var readable = events.WaitToReadAsync(connection).AsTask();
        var tick = timer.WaitForNextTickAsync(connection).AsTask();
        while (true)
        {
            await Task.WhenAny(readable, tick);
            if (readable.IsCompleted)
            {
                if (!await readable) return;
                while (events.TryRead(out var value))
                {
                    await send(value, connection);
                    lastSent = Stopwatch.GetTimestamp();
                }
                readable = events.WaitToReadAsync(connection).AsTask();
            }
            if (tick.IsCompleted)
            {
                if (!await tick) return;
                if (!readable.IsCompleted && Stopwatch.GetElapsedTime(lastSent) >= interval)
                {
                    await send(new AgentStreamEvent { Type = "heartbeat" }, connection);
                    lastSent = Stopwatch.GetTimestamp();
                }
                tick = timer.WaitForNextTickAsync(connection).AsTask();
            }
        }
    }

    private async Task ScheduleAsync(Submission job)
    {
        try { await _incoming.Writer.WriteAsync(job); }
        catch (ChannelClosedException error)
        {
            job.Probe?.Finish();
            job.Events.Writer.TryComplete(error);
        }
    }

    protected override Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // SqlSugarScope resolves its client from the logical context. Start the channel reader
        // outside the host's ambient context so parallel turns never reuse its open connection.
        using (ExecutionContext.SuppressFlow())
            return Task.Run(() => ProcessQueueAsync(stoppingToken));
    }

    private async Task ProcessQueueAsync(CancellationToken stoppingToken)
    {
        var drained = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        // The reader holds one count until it stops dispatching. Each execution releases its own count.
        var active = 1;
        Action release = () =>
        {
            if (Interlocked.Decrement(ref active) == 0) drained.TrySetResult();
        };
        try
        {
            await foreach (var submission in _incoming.Reader.ReadAllAsync(stoppingToken))
            {
                Interlocked.Increment(ref active);
                _ = ExecuteSubmissionAsync(submission, stoppingToken, release);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
        finally
        {
            _incoming.Writer.TryComplete();
            while (_incoming.Reader.TryRead(out var pending))
            {
                pending.Probe?.Finish();
                pending.Events.Writer.TryComplete(new OperationCanceledException(stoppingToken));
            }
            release();
            await drained.Task;
        }
    }

    private async Task ExecuteSubmissionAsync(Submission job, CancellationToken stoppingToken, Action release)
    {
        var bookkeepingFailed = false;
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var services = scope.ServiceProvider;
            var execution = services.GetRequiredService<ChatTurnExecutor>();
            var observing = true;
            Task Publish(AgentStreamEvent value, CancellationToken token)
            {
                // A slow socket cannot hold a model slot. Committed events remain available through recovery.
                job.Probe?.Observe(value.Type, !string.IsNullOrEmpty(value.Content));
                if (observing && !job.Events.Writer.TryWrite(value))
                {
                    observing = false;
                    job.Events.Writer.TryComplete(new ObservationInterruptedException());
                }
                return Task.CompletedTask;
            }
            await execution.RunAsync(job.User, job.Request, job.Trace, Publish, refreshUser: null, stoppingToken, job.Reservation);
        }
        catch (Exception error)
        {
            bookkeepingFailed = error is not OperationCanceledException || !stoppingToken.IsCancellationRequested;
            logger.LogWarning("Background chat delivery ended during bookkeeping ({ExceptionType}).", error.GetType().Name);
            // The delivery was accepted. A bookkeeping exception cannot establish its outcome.
            job.Events.Writer.TryComplete(new ObservationInterruptedException());
        }
        finally
        {
            try
            {
                job.Probe?.Finish(bookkeepingFailed);
                job.Events.Writer.TryComplete();
            }
            finally { release(); }
        }
    }
}
