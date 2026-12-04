using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    internal sealed record Followup(string Id, string CommandId, string NodeId, string ParentCommandId, int Attempt, string Mode, string Text)
    {
        public string Status { get; set; } = "pending";
        public string? DeliveryStage { get; set; }
        public long? QueuePosition { get; set; }
        public string? Error { get; set; }
    }

    public async Task<CanvasFollowupOptions> GetFollowupOptionsAsync(AuthenticatedUser user, string canvasId, string runId, string nodeId,
        ChatDeliveryService deliveries, CancellationToken token)
    {
        using var db = database.CopyNew();
        var (run, _, step, _) = LoadFollowupTarget(db, user, canvasId, runId, nodeId);
        if (!MayFollowup(run, step, "queue")) throw StateChanged();
        var steer = step.Agent == "codex" && step.Status == "running" &&
            await deliveries.CanSteerCanvasAsync(user, step.SessionId, step.CommandId, step.ProjectId, token);
        return new(step.Attempt, steer);
    }

    public CanvasCollaborationRun SubmitFollowup(AuthenticatedUser user, string canvasId, string runId, string nodeId, CanvasFollowupRequest request)
    {
        if (!Guid.TryParseExact(request.CommandId, "N", out var command) || request.Attempt < 1 ||
            request.Mode is not ("steer" or "queue") || request.Text?.Trim() is not { Length: > 0 and <= 4000 } text)
            throw new CanvasCollaborationException("请填写补充指令并选择当前轮或下一轮。");
        using var db = database.CopyNew();
        var id = command.ToString("N");
        for (var retry = 0; retry < 3; retry++)
        {
            var (run, plan, step, projects) = LoadFollowupTarget(db, user, canvasId, runId, nodeId);
            var existing = plan.Followups.SingleOrDefault(item => item.Id == id);
            if (existing != null)
            {
                if (existing.NodeId != nodeId || existing.Mode != request.Mode || existing.Attempt != request.Attempt || existing.Text != text)
                    throw new CanvasCollaborationException("此补充指令编号已用于另一项操作。", conflict: true);
                return ToDto(run, plan, projects);
            }
            if (request.Attempt != step.Attempt || !MayFollowup(run, step, request.Mode)) throw StateChanged();
            if (plan.Followups.Count(item => item.Status is "pending" or "running") >= 100)
                throw new CanvasCollaborationException("本次运行的待处理补充指令已满。");
            plan.Followups.Add(new(id, NewChatCommandId(), nodeId, step.CommandId, step.Attempt, request.Mode, text));
            if (SaveAndWake(db, run, plan, run.Status)) return ToDto(run, plan, projects);
        }
        throw StateChanged();
    }

    private static bool MayFollowup(AiWorkCanvasCollaboration run, Step step, string mode) =>
        !step.StopRequested && run.Status is ("running" or "paused") && (mode == "steer"
            ? step.Agent == "codex" && step.Status == "running"
            : step.Status is ("pending" or "running" or "completed"));

    private static (AiWorkCanvasCollaboration Run, Plan Plan, Step Step, HashSet<long> Projects) LoadFollowupTarget(
        ISqlSugarClient db, AuthenticatedUser user, string canvasId, string runId, string nodeId)
    {
        EnsureCanvas(db, user.Id, canvasId);
        var run = db.Queryable<AiWorkCanvasCollaboration>().First(row => row.Id == runId && row.CanvasId == canvasId && row.UserId == user.Id)
            ?? throw new CanvasCollaborationException("协同运行不存在。");
        var plan = ReadPlan(run);
        var projects = ActiveProjectIds(db, user);
        var step = plan.Steps.SingleOrDefault(item => item.NodeId == nodeId);
        if (step == null || !CanReadRunDetails(plan, projects) ||
            !db.Queryable<AiChatSession>().Any(session => session.Id == step.SessionId && session.UserId == user.Id && !session.IsDeleted &&
                !session.IsArchived && session.CodeProjectId == step.ProjectId))
            throw new CanvasCollaborationException("目标任务的会话或项目已不可访问。");
        return (run, plan, step, projects);
    }
}
