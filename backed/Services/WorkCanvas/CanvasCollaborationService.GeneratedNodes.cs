using System.Text.Json;
using System.Text.RegularExpressions;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    private const string NewLeadKey = "new:lead";
    private static readonly Regex ProposedTaskKey = new(@"\Anew:[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}\z", RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);

    private sealed class NewCanvasNodes(string userId, string canvasId, long projectId)
    {
        public long ProjectId { get; } = projectId;
        public Dictionary<string, WorkCanvasNodeDto> DraftNodes { get; } = [];
        public Dictionary<string, AiChatSession> Sessions { get; } = [];
        public Dictionary<string, AiWorkCanvasNode> Nodes { get; } = [];

        public void Add(string key, string title, string agent, long? projectTaskId = null)
        {
            var session = NewExecutionSession(userId, ProjectId, title, agent, projectTaskId);
            Sessions.Add(session.Id, session);
            DraftNodes.Add(key, new WorkCanvasNodeDto { Id = key, SessionId = session.Id, Agent = agent });
            Nodes.Add(key, new AiWorkCanvasNode { CanvasId = canvasId, ChatSessionId = session.Id });
        }
    }

    private static AiChatSession NewExecutionSession(string userId, long? projectId, string title, string agent, long? projectTaskId)
    {
        var preferences = new Dictionary<string, object> { ["agent"] = agent };
        if (projectTaskId.HasValue) preferences["project_task_id"] = projectTaskId.Value;
        return new AiChatSession { UserId = userId, CodeProjectId = projectId, Title = title, PreferencesJson = JsonSerializer.Serialize(preferences) };
    }

    private static NewCanvasNodes PrepareNewLead(AuthenticatedUser user, WorkCanvasSnapshotDto canvas,
        CanvasCollaborationApproval request, long projectId, bool importsTasks)
    {
        if (request.Scope != "lead" || request.Tasks is not [{ NodeId: NewLeadKey }] || importsTasks || canvas.Nodes.Count > 0 ||
            projectId <= 0 || (canvas.ScopeProjectId.HasValue && canvas.ScopeProjectId != projectId))
            throw new CanvasCollaborationException("请选择空白画布所属的项目，再让 Lead 拟定方案。");
        var prepared = new NewCanvasNodes(user.Id, canvas.Id, projectId);
        prepared.Add(NewLeadKey, "画布 Lead 方案", "codex");
        return prepared;
    }

    private static NewCanvasNodes PrepareProposedTasks(ISqlSugarClient db, AuthenticatedUser user, WorkCanvasSnapshotDto canvas,
        CanvasCollaborationApproval request, Plan source)
    {
        if (source.Steps[0].ProjectId is not long projectId || (canvas.ScopeProjectId.HasValue && canvas.ScopeProjectId != projectId))
            throw new CanvasCollaborationException("团队任务须与 Lead 方案属于同一项目。");
        var draft = ReadLeadDraft(db, request.SourceRunId!, source);
        var proposed = draft.Tasks.ToDictionary(task => task.NodeId);
        var prepared = new NewCanvasNodes(user.Id, canvas.Id, projectId);
        foreach (var assignment in request.Tasks)
        {
            if (!proposed.TryGetValue(assignment.NodeId, out var task))
                throw new CanvasCollaborationException("参与节点必须来自这份 Lead 方案，请重新载入草案。");
            var agent = assignment.Agent ?? "codex";
            if (agent is not ("codex" or "default" or DshChatService.AgentId))
                throw new CanvasCollaborationException("此 Agent 暂不支持协同运行。请调整任务的 Agent。");
            prepared.Add(task.NodeId, task.Title!, agent);
        }
        return prepared;
    }

    private static bool IsProposedTaskKey(string? key) => key != null && key != NewLeadKey && key.Length <= 36 && ProposedTaskKey.IsMatch(key);

    private static void SaveNewCanvasNodes(ISqlSugarClient db, AuthenticatedUser user, string canvasId, NewCanvasNodes prepared,
        IReadOnlyList<Step> steps, bool addToCanvas)
    {
        // The approval journal holds the canvas row lock through the inserts.
        InsertExecutionSessions(db, user.Id, prepared.Sessions.Values.ToList());
        if (!addToCanvas) return;
        var existing = db.Queryable<AiWorkCanvasNode>().Where(node => node.CanvasId == canvasId).ToList();
        var originY = existing.Count == 0 ? 80 : Math.Max(80, existing.Max(node => node.PositionY) + 360);
        var nodes = prepared.Nodes.Values.ToList();
        PositionNewNodes(nodes, steps, originY);
        db.Insertable(nodes).ExecuteCommand();
        AdvanceCanvasLayoutVersion(db, canvasId);
    }

    private static void InsertExecutionSessions(ISqlSugarClient db, string userId, List<AiChatSession> sessions)
    {
        var sort = db.Queryable<AiChatSession>().Where(session => session.UserId == userId && !session.IsDeleted).Max(session => session.SortOrder) ?? 0;
        foreach (var session in sessions) session.SortOrder = ++sort;
        db.Insertable(sessions).ExecuteCommand();
    }

    private static void AdvanceCanvasLayoutVersion(ISqlSugarClient db, string canvasId)
    {
        var now = DateTime.UtcNow;
        db.Updateable<AiWorkCanvas>().SetColumns(canvas => canvas.Version == SqlFunc.IsNull(canvas.Version, 1) + 1)
            .SetColumns(canvas => canvas.UpdatedAt == now).Where(canvas => canvas.Id == canvasId).ExecuteCommand();
    }

    private static void PositionNewNodes(List<AiWorkCanvasNode> nodes, IReadOnlyList<Step> steps, decimal originY)
    {
        if (steps.All(step => step.Dependencies.Length == 0))
        {
            for (var index = 0; index < nodes.Count; index++)
            {
                nodes[index].PositionX = 80 + index % 3 * 340;
                nodes[index].PositionY = originY + index / 3 * 360;
            }
            return;
        }

        var byId = steps.ToDictionary(step => step.NodeId);
        var computed = new Dictionary<string, int>();
        int Level(string id)
        {
            if (computed.TryGetValue(id, out var level)) return level;
            var inputs = byId[id].Dependencies;
            return computed[id] = inputs.Length == 0 ? 0 : inputs.Max(Level) + 1;
        }
        foreach (var layer in nodes.GroupBy(node => Level(node.Id)))
        {
            var index = 0;
            foreach (var node in layer)
            {
                node.PositionX = 80 + layer.Key * 340;
                node.PositionY = originY + index++ * 360;
            }
        }
    }
}
