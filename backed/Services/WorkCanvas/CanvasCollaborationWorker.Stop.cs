using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

internal sealed partial class CanvasCollaborationWorker
{
    private readonly TimeSpan stopConfirmation = TimeSpan.FromSeconds(
        int.TryParse(configuration["WorkCanvas:StopConfirmationSeconds"], out var seconds) ? Math.Clamp(seconds, 1, 120) : 15);
    private readonly Dictionary<string, StopSignal> stopSignals = new(StringComparer.Ordinal);
    private sealed record StopSignal(Task<bool> Request, DateTime RetryAt);

    private static DateTime? EarliestStop(DateTime? run, DateTime? task) =>
        run == null || task < run ? task : run;

    private bool WaitForTurn(ISqlSugarClient db, AuthenticatedUser? actor, string sessionId, string commandId,
        RunningAttempt? operation, DateTime? stopAt, DateTime now, CancellationToken token, out bool timedOut)
    {
        timedOut = false;
        if (operation?.Completion.IsCompleted == true) return false;
        if (stopAt is not DateTime requestedAt) return operation != null;

        // After restart we may withdraw the exact queued item. A missing live turn is settled from its durable receipt.
        if (operation == null && (actor == null || !HasQueuedTurn(db, actor.Id, sessionId, commandId))) return false;
        timedOut = now - requestedAt >= stopConfirmation;
        if (actor != null && (!timedOut || !stopSignals.ContainsKey(commandId)))
            SignalStop(actor, sessionId, commandId, now, token);
        return !timedOut;
    }

    private static bool HasQueuedTurn(ISqlSugarClient db, string userId, string sessionId, string commandId)
    {
        var key = ChatCommandStore.Key(userId, commandId);
        return db.Queryable<AiChatDelivery>().Any(row => row.Id == key && row.UserId == userId &&
            row.SessionId == sessionId && row.Status == "queued");
    }

    private void SignalStop(AuthenticatedUser actor, string sessionId, string commandId, DateTime now, CancellationToken token)
    {
        if (stopSignals.TryGetValue(commandId, out var previous) &&
            (!previous.Request.IsCompletedSuccessfully || previous.Request.Result || now < previous.RetryAt)) return;

        // Cancellation callbacks can block inside the dispatcher. They must not hold up the canvas scan.
        using (ExecutionContext.SuppressFlow())
        {
            var request = Task.Run(() => SendStopAsync(actor, sessionId, commandId, token));
            stopSignals[commandId] = new(request, now.AddSeconds(1));
            _ = request.ContinueWith(static (_, state) => ((CanvasCollaborationWakeup)state!).Notify(), scan,
                CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        }
    }

    private async Task<bool> SendStopAsync(AuthenticatedUser actor, string sessionId, string commandId, CancellationToken token)
    {
        try { return await chat.CancelAsync(actor, sessionId, commandId, token); }
        catch (Exception error) when (error is UnauthorizedAccessException or InvalidOperationException || token.IsCancellationRequested)
        {
            // The command may still be registering, finished already, or inaccessible to the current user.
            return false;
        }
        catch (Exception error)
        {
            logger.LogWarning("Canvas stop request for {CommandId} could not be sent ({ExceptionType}).", commandId, error.GetType().Name);
            return false;
        }
    }

    private static Outcome UnconfirmedStop() => new("uncertain", Error: "等待停止确认超时。请打开原会话核对该次执行。");
}
