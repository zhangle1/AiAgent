using System.Text;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using SqlSugar;
using static AiAgent.Backend.Services.WorkCanvas.CanvasCollaborationService;

namespace AiAgent.Backend.Services.WorkCanvas;

internal sealed partial class CanvasCollaborationWorker
{
    private async Task<bool> SettleFollowupsAsync(ISqlSugarClient db, AiWorkCanvasCollaboration run, Plan plan,
        Dictionary<string, Step> steps, AuthenticatedUser? actor, bool stopping, DateTime observedAt, List<SettledAttempt> settled,
        List<QueuedRecovery> recoveries, CancellationToken token)
    {
        var changed = false;
        foreach (var item in plan.Followups.Where(item => item.Status is "pending" or "running"))
        {
            var target = steps[item.NodeId];
            if (item.Status == "pending")
            {
                if (stopping || target.StopRequested || target.CommandId != item.ParentCommandId || target.Status == "stopped")
                {
                    item.Status = "stopped";
                    changed = true;
                }
                else if (target.Status is "failed" or "uncertain" || (item.Mode == "steer" && target.Status != "running"))
                {
                    item.Status = "failed";
                    item.Error = item.Mode == "steer" ? "目标轮次已经结束或不可追加。" : "目标轮次需要先成功完成。";
                    changed = true;
                }
                continue;
            }

            if (active.TryGetValue(item.CommandId, out var operation))
            {
                var stage = operation.DeliveryStage;
                var position = item.Mode == "queue" ? operation.QueuePosition : null;
                if (stage != item.DeliveryStage || position != item.QueuePosition)
                {
                    item.DeliveryStage = stage;
                    item.QueuePosition = position;
                    changed = true;
                }
            }
            var stopAt = EarliestStop(plan.StopRequestedAt, target.StopRequestedAt);
            if (WaitForTurn(db, actor, target.SessionId, item.CommandId, operation, stopAt, observedAt, token, out var stopTimedOut)) continue;
            if (operation == null && !stopping && !target.StopRequested && item.Mode == "queue" &&
                target.CommandId == item.ParentCommandId && target.Status == "completed" &&
                FindQueuedRecovery(db, run.UserId, target.SessionId, item.CommandId, item.DeliveryStage) is { } queued)
            {
                recoveries.Add(new(target, queued, item));
                changed |= item.DeliveryStage != "accepted" || item.QueuePosition != queued.Position;
                item.DeliveryStage = "accepted";
                item.QueuePosition = queued.Position;
                continue;
            }
            var result = stopTimedOut ? UnconfirmedStop() : operation == null
                ? ReadFollowupOutcome(db, run.UserId, target, item) : await operation.Completion;
            item.Status = result.Status;
            item.Error = result.Error;
            item.DeliveryStage ??= result.DeliveryStage;
            item.QueuePosition ??= result.QueuePosition;
            settled.Add(new(item.CommandId, !stopTimedOut && (operation == null || operation.Recovering) ? result.Status : null, stopTimedOut));
            changed = true;
        }
        return changed;
    }

    private static List<Followup> ClaimFollowups(Plan plan, Dictionary<string, Step> steps, string status, DispatchSlots slots)
    {
        var claimed = new List<Followup>();
        if (status is not ("running" or "paused")) return claimed;
        var occupied = plan.Followups.Where(item => item.Status == "running").Select(item => item.NodeId).ToHashSet();
        foreach (var item in plan.Followups.Where(item => item.Status == "pending"))
        {
            if (occupied.Contains(item.NodeId)) continue;
            var target = steps[item.NodeId];
            if (target.StopRequested) continue;
            if (item.Mode == "queue")
            {
                if (status != "running" || target.Status != "completed" || !slots.TryTake(target.Agent)) continue;
            }
            else if (target.Status != "running") continue;
            occupied.Add(item.NodeId);
            item.Status = "running";
            claimed.Add(item);
        }
        return claimed;
    }

    private RunningAttempt SubmitFollowupOutsideContext(string runId, AuthenticatedUser user, Step target, Followup item, CancellationToken token) =>
        StartAttempt(runId, user.Id, target.Agent, attempt => ExecuteFollowupAsync(runId, user, target, item, attempt, token), usesSlot: item.Mode == "queue");

    private async Task<Outcome> ExecuteFollowupAsync(string runId, AuthenticatedUser user, Step target, Followup item, RunningAttempt operation, CancellationToken token)
    {
        const string unavailable = "补充指令未确认执行，请核对目标会话。";
        var enteredChat = false;
        try
        {
            var request = BuildFollowupRequest(runId, user, target, item, operation.Recovering);
            enteredChat = true;
            await chat.DispatchStreamAsync(user, request, null, (value, _) =>
            {
                operation.Observe(value);
                return Task.CompletedTask;
            }, _ => Task.FromResult(user), token);
        }
        catch (ChatDeliveryException error) when (!token.IsCancellationRequested && !operation.Recovering)
        {
            return new("failed", Error: error.Message);
        }
        catch (Exception error) when (!token.IsCancellationRequested)
        {
            logger.LogWarning("Canvas followup {FollowupId} could not dispatch ({ExceptionType}).", item.Id, error.GetType().Name);
        }
        token.ThrowIfCancellationRequested();
        using var db = database.CopyNew();
        return enteredChat ? ReadFollowupOutcome(db, user.Id, target, item, knowLocalSubmission: !operation.Recovering) : new("failed", Error: unavailable);
    }

    private ChatCompleteRequest BuildFollowupRequest(string runId, AuthenticatedUser user, Step target, Followup item, bool recovering)
    {
        using var db = database.CopyNew();
        var run = db.Queryable<AiWorkCanvasCollaboration>().First(row => row.Id == runId && row.UserId == user.Id);
        if (run?.Status is not ("running" or "paused") || !CanvasAvailable(db, user.Id, run.CanvasId) ||
            (target.ProjectId is long project && !new ProjectAccessService(db).CanAccess(user, project)) ||
            !db.Queryable<AiChatSession>().Any(session => session.Id == target.SessionId && session.UserId == user.Id &&
                !session.IsDeleted && !session.IsArchived && session.CodeProjectId == target.ProjectId))
            throw new UnauthorizedAccessException();
        var plan = ReadPlan(run);
        if (!plan.Followups.Any(followup => followup.CommandId == item.CommandId && followup.Status == "running") ||
            !plan.Steps.Any(step => step.NodeId == target.NodeId && step.CommandId == item.ParentCommandId && !step.StopRequested &&
                step.Status == (item.Mode == "steer" ? "running" : "completed")))
            throw new InvalidOperationException("目标轮次已变化。");
        var snapshots = CanvasCollaborationMaterials.ReadVersion(db, runId, plan, target.MaterialsVersion ?? 1);
        CanvasCollaborationMaterials.RequireRead(db, user, snapshots);
        if (recovering) return QueuedRecoveryRequest(target, item.CommandId);

        var message = new StringBuilder().AppendLine("工作画布补充指令");
        if (item.Mode == "queue")
        {
            var answer = db.Queryable<AiChatMessage>().First(row => row.Id == target.MessageId && row.SessionId == target.SessionId && row.Role == "assistant")
                ?? throw new InvalidOperationException("目标轮次的已保存回复不可用。");
            var body = plan.CollectAgentReports ? WithoutAgentFrame(answer.Content) : answer.Content;
            message.AppendLine("按原任务的范围继续只读分析。以下是用户请求及目标轮次的已保存回复。")
                .AppendLine("原任务").AppendLine(target.Instruction).AppendLine("用户补充").AppendLine(item.Text)
                .AppendLine("上一轮回复").AppendLine(body[..Math.Min(body.Length, 5000)]);
        }
        else
        {
            message.AppendLine("在已批准的工作范围和权限内处理。").AppendLine(item.Text);
        }
        var request = new ChatCompleteRequest
        {
            CommandId = item.CommandId, SessionId = target.SessionId, CodeProjectId = target.ProjectId,
            Agent = target.Agent == "default" ? null : target.Agent,
            ModelId = target.Agent == "default" ? target.ModelId : null,
            CodexModelId = target.Agent == "codex" ? target.ModelId : null,
            CodexSandboxMode = target.Agent == "codex" ? "read-only" : null,
            Mode = item.Mode == "queue" ? "read_only" : "chat",
            CanvasSteerTargetCommandId = item.Mode == "steer" ? item.ParentCommandId : null,
            ClientRuntimeId = "canvas-collaboration", DeliveryIntent = item.Mode, Message = message.ToString()
        };
        if (item.Mode == "queue" && snapshots.Count > 0)
            (materials ?? throw new CanvasCollaborationException("运行资料服务暂不可用。")).Bind(runId, user, request);
        return request;
    }

    private static Outcome ReadFollowupOutcome(ISqlSugarClient db, string userId, Step target, Followup item, bool knowLocalSubmission = false)
    {
        var key = ChatCommandStore.Key(userId, item.CommandId);
        var delivery = db.Queryable<AiChatDelivery>().First(row => row.Id == key && row.UserId == userId && row.SessionId == target.SessionId);
        var outcome = ReadOutcome(db, userId, target.SessionId, item.CommandId, knowLocalSubmission: knowLocalSubmission);
        if (outcome.Status == "uncertain") outcome = delivery?.Status switch
        {
            "steered" => new("steered"),
            "queued" when delivery.Held => new("held", Error: "已保留在会话队列，等待显式恢复。"),
            "queued" => new("uncertain", Error: "排队指令需要在会话中核对。"),
            _ => outcome,
        };
        return delivery == null ? outcome : outcome with
        {
            DeliveryStage = "accepted",
            QueuePosition = item.Mode == "queue" && delivery.Position > 0 ? delivery.Position : null
        };
    }
}
