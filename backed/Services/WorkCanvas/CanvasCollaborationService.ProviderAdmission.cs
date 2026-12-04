using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Admin;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    internal static void RequireProviderAdmission(ISqlSugarClient database, ChatCompleteRequest request)
    {
        if (request.RuntimeUserId is not { } userId || request.CommandId is not { } commandId)
            throw new UnauthorizedAccessException();
        using var db = database.CopyNew();
        var user = CanvasCollaborationWorkspaces.CurrentUser(db, userId);
        var matches = db.Queryable<AiWorkCanvasCollaboration>().Where(row => row.UserId == userId &&
            (row.Status == "running" || row.Status == "paused") && row.PlanJson.Contains(commandId)).ToList()
            .Select(row => (Row: row, Plan: ReadPlan(row)));
        var match = matches.Select(item => (item.Row, item.Plan, Step: FindRunningCommand(item.Plan, request)))
            .FirstOrDefault(item => item.Step != null);
        if (match.Step is not { } step || !CanvasAvailable(db, userId, match.Row.CanvasId)) throw new UnauthorizedAccessException();
        if (step.ProjectId is long project && !new ProjectAccessService(db).CanAccess(user, project))
            throw new UnauthorizedAccessException();
        var sessions = (step.Handoffs ?? CaptureHandoffs(match.Plan, step)).Select(input => input.SessionId).Append(step.SessionId).Distinct().ToArray();
        var available = db.Queryable<AiChatSession>().Count(session => sessions.Contains(session.Id) && session.UserId == user.Id &&
            session.CodeProjectId == step.ProjectId && !session.IsDeleted && !session.IsArchived);
        if (available != sessions.Length) throw new UnauthorizedAccessException();
        CanvasCollaborationMaterials.RequireRead(db, user, CanvasCollaborationMaterials.ReadVersion(db, match.Row.Id, match.Plan, step.MaterialsVersion ?? 1));
    }

    internal static Step? FindRunningCommand(Plan plan, ChatCompleteRequest request)
    {
        var followup = plan.Followups.SingleOrDefault(item => item.CommandId == request.CommandId && item.Status == "running" && item.Mode == "queue");
        return plan.Steps.SingleOrDefault(item => item.SessionId == request.SessionId && item.ProjectId == request.CodeProjectId &&
            !item.StopRequested && ((item.CommandId == request.CommandId && item.Status == "running") ||
                (item.CommandId == followup?.ParentCommandId && item.Status == "completed")));
    }
}
