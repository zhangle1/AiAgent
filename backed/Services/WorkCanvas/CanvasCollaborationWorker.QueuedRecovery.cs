using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using SqlSugar;
using static AiAgent.Backend.Services.WorkCanvas.CanvasCollaborationService;

namespace AiAgent.Backend.Services.WorkCanvas;

internal sealed partial class CanvasCollaborationWorker
{
    private sealed record QueuedRecovery(Step Step, AiChatDelivery Delivery, Followup? Followup = null);

    private static AiChatDelivery? FindQueuedRecovery(ISqlSugarClient db, string userId, string sessionId, string commandId, string? stage)
    {
        if (stage is not (null or "accepted") || !commandId.StartsWith(ChatCommandStore.CanvasCollaborationCommandPrefix, StringComparison.Ordinal))
            return null;
        var key = ChatCommandStore.Key(userId, commandId);
        var delivery = db.Queryable<AiChatDelivery>().First(row => row.Id == key && row.UserId == userId && row.SessionId == sessionId &&
            row.CommandId == commandId && row.Status == "queued" && row.Position > 0);
        return delivery != null && !db.Queryable<AiChatCommand>().Any(row => row.Id == key) ? delivery : null;
    }

    private void ResumeQueuedAttempts(ISqlSugarClient db, string runId, AuthenticatedUser user, Plan plan, IReadOnlyList<QueuedRecovery> recoveries,
        DispatchSlots slots, CancellationToken token)
    {
        foreach (var recovery in recoveries)
        {
            if (!slots.HasRoom) break;
            var (step, delivery, followup) = recovery;
            // Leave an earlier unresolved turn and the session's FIFO order under chat queue control.
            if (db.Queryable<AiChatDelivery>().Any(row => row.UserId == user.Id && row.SessionId == delivery.SessionId &&
                row.Position < delivery.Position && (row.Status == "queued" || row.Status == "running" || row.Status == "steering" || row.Status == "uncertain")))
                continue;
            if (!slots.TryTake(step.Agent)) continue;
            var operation = followup == null
                ? StartAttempt(runId, user.Id, step.Agent, attempt => SubmitAsync(runId, user, plan, step, attempt, token), recovering: true)
                : StartAttempt(runId, user.Id, step.Agent, attempt => ExecuteFollowupAsync(runId, user, step, followup, attempt, token), recovering: true);
            active.Add(delivery.CommandId, operation);
        }
    }

    private static ChatCompleteRequest QueuedRecoveryRequest(Step step, string commandId) => new()
    {
        SessionId = step.SessionId, CodeProjectId = step.ProjectId, CommandId = commandId,
        ClientRuntimeId = "canvas-collaboration", ResumeQueued = true, CanvasQueuedRecovery = true
    };
}
