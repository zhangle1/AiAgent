using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    internal static CanvasTaskHandoff[] CaptureHandoffs(Plan plan, Step recipient) => plan.AreaFiles ? [] :
        plan.Steps.Where(source => recipient.Dependencies.Contains(source.NodeId) || (recipient.Area != null &&
                recipient.Area == source.Area && recipient.NodeId != source.NodeId && source.Status == "completed" && source.Deliverables is { Length: > 0 }))
            .Select(source => new CanvasTaskHandoff(source.NodeId, source.SessionId, source.Title, source.Attempt,
                source.CommandId, source.MessageId, source.WriteArtifact?.SnapshotSha256,
                recipient.Dependencies.Contains(source.NodeId) && recipient.WriteRepositoryId == null && source.WriteArtifact != null)
            {
                Deliverables = source.Deliverables,
                ExpectedDeliverable = source.ExpectedDeliverable,
                SharedArea = recipient.Area == source.Area ? source.Area : null,
            }).ToArray();

    public CanvasHandoffReply ReadHandoffReply(AuthenticatedUser user, string canvasId, string runId, string nodeId,
        int attempt, string sourceNodeId)
    {
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var row = db.Queryable<AiWorkCanvasCollaboration>().First(item => item.Id == runId && item.CanvasId == canvasId && item.UserId == user.Id)
            ?? throw MissingHandoff();
        var plan = ReadPlan(row);
        if (!CanReadRunDetails(plan, ActiveProjectIds(db, user))) throw MissingHandoff();
        var recipient = plan.Steps.SingleOrDefault(task => task.NodeId == nodeId) ?? throw MissingHandoff();
        var sources = attempt == recipient.Attempt ? recipient.Handoffs :
            attempt > 0 && attempt <= recipient.PreviousAttempts.Count ? recipient.PreviousAttempts[attempt - 1].Handoffs : null;
        var source = sources?.SingleOrDefault(input => input.NodeId == sourceNodeId) ?? throw MissingHandoff();
        if (!db.Queryable<AiChatSession>().Any(session => session.Id == source.SessionId && session.UserId == user.Id &&
            !session.IsDeleted && !session.IsArchived && session.CodeProjectId == recipient.ProjectId))
            throw MissingHandoff();
        return ReadHandoffOutput(db, plan, source);
    }

    internal static CanvasHandoffReply ReadHandoffOutput(ISqlSugarClient db, Plan plan, CanvasTaskHandoff source)
    {
        if (source.MessageId is not long messageId) throw MissingHandoff();
        var content = AgentReply(db, source.SessionId, messageId) ?? throw MissingHandoff();
        return Excerpt(plan.CollectAgentReports ? WithoutAgentFrame(content) : content, MaxTaskReportCharacters);
    }

    private static CanvasCollaborationException MissingHandoff() =>
        new("该尝试的上游回复不可用，请核对原会话及权限。", conflict: true);
}
