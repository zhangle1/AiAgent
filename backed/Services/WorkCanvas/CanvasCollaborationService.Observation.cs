using System.Text.Json;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Agentic;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    public CanvasTaskObservation ObserveTask(AuthenticatedUser user, string canvasId, string runId, string nodeId, int attempt, long after)
    {
        if (attempt < 1 || after < 0) throw new CanvasCollaborationException("任务输出的查询参数无效。");
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var row = db.Queryable<AiWorkCanvasCollaboration>().First(item => item.Id == runId && item.CanvasId == canvasId && item.UserId == user.Id)
            ?? throw MissingObservation();
        var plan = ReadPlan(row);
        var step = plan.Steps.SingleOrDefault(item => item.NodeId == nodeId) ?? throw MissingObservation();
        var previous = attempt < step.Attempt && attempt <= step.PreviousAttempts.Count ? step.PreviousAttempts[attempt - 1] : null;
        var current = attempt == step.Attempt;
        var sessionId = current ? step.SessionId : previous?.SessionId;
        var commandId = current ? step.CommandId : previous?.CommandId;
        if (sessionId == null || commandId == null || !db.Queryable<AiChatSession>().Any(session =>
            session.Id == sessionId && session.UserId == user.Id && !session.IsDeleted && !session.IsArchived && session.CodeProjectId == step.ProjectId))
            throw MissingObservation();

        var key = ChatCommandStore.Key(user.Id, commandId);
        var command = db.Queryable<AiChatCommand>().First(item => item.Id == key && item.SessionId == sessionId);
        var projects = ActiveProjectIds(db, user);
        if ((step.ProjectId is long project && !projects.Contains(project)) ||
            JsonSerializer.Deserialize<long[]>(command?.ProjectIdsJson ?? "[]")!.Any(id => !projects.Contains(id)))
            throw MissingObservation();

        var status = current ? step.Status : previous!.Status;
        if (command == null) return new([], after, false, current && status is ("pending" or "running"), status);
        const int pageSize = 32;
        var entries = db.Queryable<AiChatCommandEvent>().Where(item => item.CommandId == key && item.Id > after)
            .OrderBy(item => item.Id).Take(pageSize + 1).ToList();
        var hasMore = entries.Count > pageSize;
        if (hasMore) entries.RemoveAt(pageSize);
        var events = new List<CanvasTaskOutputEvent>();
        foreach (var entry in entries)
        {
            if (entry.PayloadJson == null) continue;
            var item = JsonSerializer.Deserialize<AgentStreamEvent>(entry.PayloadJson, Json);
            if (item?.Type is "content" or "done")
            {
                var body = item.Type == "done" && plan.CollectAgentReports ? WithoutAgentFrame(item.Content) : item.Content;
                if (body.Length == 0 && item.Type == "content") continue;
                var excerpt = Excerpt(body, item.Type == "done" ? 64000 : 32768);
                events.Add(new(entry.Id, item.Type, excerpt.Output, excerpt.Truncated));
            }
            else if (item?.Type is "provider_request_started" or "tool" or "tool_result" or "completed" or "error" or "cancelled")
                events.Add(new(entry.Id, item.Type, null));
        }
        return new(events, entries.Count == 0 ? after : entries[^1].Id, hasMore,
            current && status == "running" && ChatCommandStore.IsCurrentRunning(command), status);
    }

    private static CanvasCollaborationException MissingObservation() =>
        new("该次任务的输出不可访问，请检查项目和会话权限。", conflict: true);
}
