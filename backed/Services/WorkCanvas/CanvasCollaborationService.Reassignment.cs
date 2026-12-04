using System.Text.Json;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    public CanvasCollaborationRun ReassignTask(AuthenticatedUser user, string canvasId, string runId, string nodeId, CanvasTaskReassignment request)
    {
        if (!Guid.TryParseExact(request.CommandId, "N", out var command) || request.Attempt < 1 || string.IsNullOrWhiteSpace(request.Agent))
            throw new CanvasCollaborationException("请选择新的执行 Agent，并核对任务的当前尝试。");
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var commandId = command.ToString("N");
        var fingerprint = Hash(JsonSerializer.Serialize(request with { CommandId = commandId }, Json));

        for (var retry = 0; retry < 3; retry++)
        {
            var row = db.Queryable<AiWorkCanvasCollaboration>().First(item => item.Id == runId && item.CanvasId == canvasId && item.UserId == user.Id)
                ?? throw new CanvasCollaborationException("协同运行不存在。");
            var plan = ReadPlan(row);
            var task = RequireTaskForAction(db, user, plan, new(row.Version, "reassign", nodeId));
            var prior = plan.Steps.SelectMany(step => step.PreviousAttempts.Select(attempt => (step.NodeId, Attempt: attempt)))
                .FirstOrDefault(item => item.Attempt.ReassignmentCommandId == commandId);
            if (prior.Attempt != null)
            {
                if (prior.NodeId != nodeId || prior.Attempt.ReassignmentHash != fingerprint) throw StateChanged();
                return ToDto(row, plan, AllowedDetailProjects(db, user, plan));
            }
            if (task.Attempt != request.Attempt || plan.Scope == "lead" || row.Status is not ("running" or "paused" or "failed"))
                throw StateChanged();
            if ((task.Status is not ("pending" or "failed") && !(task.Status == "stopped" && task.StopRequested)) ||
                plan.Followups.Any(item => item.NodeId == task.NodeId && item.Status is "running" or "uncertain"))
                throw new CanvasCollaborationException("请先停止该任务，并确认当前尝试和补充指令已结束。", conflict: true);
            if (HasOtherActiveUse(db, user.Id, canvasId, runId, task))
                throw new CanvasCollaborationException("此会话节点仍由其他协同运行使用，请等其他运行结束再改派。", conflict: true);

            RequireExecutionAssignment(db, task.ProjectId, request.Agent, request.WriteRepositoryId);
            var session = NewExecutionSession(user.Id, task.ProjectId, task.Title, request.Agent, task.ProjectTaskId);
            var updated = task with
            {
                SessionId = session.Id, Agent = request.Agent, ModelId = null, WriteRepositoryId = request.WriteRepositoryId,
            };
            StartNewAttempt(updated, SnapshotAttempt(task) with { ReassignmentCommandId = commandId, ReassignmentHash = fingerprint });
            plan.Steps[plan.Steps.IndexOf(task)] = updated;
            var status = row.Status == "paused" ? "paused" : "running";
            if (SaveAndWake(db, row, plan, status, saveRelated: () =>
            {
                RequireOwnedTaskSession(db, user, task);
                CanvasCollaborationMaterials.RequireRead(db, user, plan.Materials);
                RebindTaskNode(db, canvasId, task, session, request.Agent);
            })) return ToDto(row, plan, AllowedDetailProjects(db, user, plan));
        }
        throw StateChanged();
    }

    private static bool HasOtherActiveUse(ISqlSugarClient db, string userId, string canvasId, string runId, Step task) =>
        db.Queryable<AiWorkCanvasCollaboration>().Where(row => row.Id != runId && row.CanvasId == canvasId && row.UserId == userId &&
            (row.Status == "running" || row.Status == "paused" || row.Status == "stopping" || row.Status == "uncertain"))
            .ToList().Any(row =>
            {
                var plan = ReadPlan(row);
                var sameNode = plan.Steps.FirstOrDefault(step => step.NodeId == task.NodeId && step.SessionId == task.SessionId);
                return sameNode != null && (sameNode.Status is "pending" or "running" or "uncertain" ||
                    plan.Followups.Any(item => item.NodeId == sameNode.NodeId && item.Status is "pending" or "running" or "uncertain"));
            });

    private static void RebindTaskNode(ISqlSugarClient db, string canvasId, Step task, AiChatSession session, string agent)
    {
        var node = db.Queryable<AiWorkCanvasNode>().First(item => item.CanvasId == canvasId && item.Id == task.NodeId && item.ChatSessionId == task.SessionId)
            ?? throw new CanvasCollaborationException("画布节点已移除或已换绑会话，请刷新后再改派。", conflict: true);
        var data = WorkCanvasService.SetExecutionAgent(node.DataJson, agent);
        var timestamp = DateTime.UtcNow;
        InsertExecutionSessions(db, session.UserId, [session]);
        if (db.Updateable<AiWorkCanvasNode>().SetColumns(item => new AiWorkCanvasNode
            { ChatSessionId = session.Id, DataJson = data, UpdatedAt = timestamp })
            .Where(item => item.CanvasId == canvasId && item.Id == task.NodeId && item.ChatSessionId == task.SessionId).ExecuteCommand() != 1)
            throw StateChanged();
        AdvanceCanvasLayoutVersion(db, canvasId);
    }
}
