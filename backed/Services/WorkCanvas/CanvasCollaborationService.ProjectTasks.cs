using System.Text.Json;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Task;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    public CanvasProjectTaskDraft PreviewProjectTaskDraft(AuthenticatedUser user, string canvasId, CanvasProjectTaskDraftRequest request)
    {
        using var db = database.CopyNew();
        var canvas = db.Queryable<AiWorkCanvas>().First(item => item.Id == canvasId && item.UserId == user.Id &&
            (item.IsArchived == false || item.IsArchived == null)) ?? throw new CanvasCollaborationException("当前画布不可访问。");
        var (projectId, tasks) = ReadProjectTasks(db, user, canvas.ScopeProjectId, request.TaskIds);
        var items = tasks.Select(task => new CanvasProjectTaskDraftItem(ProjectTaskKey(task.Id), task.Id, ProjectTaskTitle(task),
            TruncateProjectTaskText($"处理项目任务：{ProjectTaskTitle(task)}" +
                (string.IsNullOrWhiteSpace(task.WorkItemId) ? "" : $"\n工作项 ID：{task.WorkItemId}") +
                (string.IsNullOrWhiteSpace(task.Description) ? "\n请结合项目现状分析并给出处理结果。" : $"\n\n{task.Description.Trim()}"), 4000),
            ProjectTaskFingerprint(task))).ToArray();
        return new(projectId, "处理项目任务\n" + string.Join("\n", items.Select(item => $"- {item.Title}")), items);
    }

    private static NewCanvasNodes PrepareProjectTaskNodes(ISqlSugarClient db, AuthenticatedUser user,
        WorkCanvasSnapshotDto canvas, CanvasCollaborationApproval request)
    {
        if (request.Scope != "team" || request.SourceRunId != null || request.Tasks.Any(assignment =>
            assignment.ProjectTaskId is not long id || assignment.NodeId != ProjectTaskKey(id) ||
            string.IsNullOrWhiteSpace(assignment.TaskSnapshotSha256)))
            throw new CanvasCollaborationException("请从项目任务重新生成团队分工草稿。");

        var (projectId, tasks) = ReadProjectTasks(db, user, canvas.ScopeProjectId, request.Tasks.Select(task => task.ProjectTaskId!.Value).ToArray());
        RequireCurrentProjectTasks(tasks, request);
        var prepared = new NewCanvasNodes(user.Id, canvas.Id, projectId);
        foreach (var task in tasks)
            prepared.Add(ProjectTaskKey(task.Id), TruncateProjectTaskText(ProjectTaskTitle(task), 160), "codex", task.Id);
        return prepared;
    }

    private static void RecheckProjectTasks(ISqlSugarClient db, AuthenticatedUser user, long projectId, CanvasCollaborationApproval request)
    {
        var (_, tasks) = ReadProjectTasks(db, user, projectId, request.Tasks.Select(task => task.ProjectTaskId!.Value).ToArray());
        RequireCurrentProjectTasks(tasks, request);
    }

    private static (long ProjectId, List<AiProjectTask> Tasks) ReadProjectTasks(ISqlSugarClient db, AuthenticatedUser user,
        long? scopeProjectId, IReadOnlyList<long> ids)
    {
        if (ids is not { Count: > 0 and <= MaxTasks } || ids.Distinct().Count() != ids.Count || ids.Any(id => id <= 0))
            throw new CanvasCollaborationException("请选择 1 至 10 项不同的项目任务。");
        var selected = ids.ToArray();
        var owned = db.Queryable<AiProjectTask>().Where(task => selected.Contains(task.Id) && task.UserId == user.Id && !task.IsDeleted)
            .ToList().ToDictionary(task => task.Id);
        if (owned.Count != selected.Length || owned.Values.Select(task => task.CodeProjectId).Distinct().ToArray() is not [long projectId] ||
            (scopeProjectId.HasValue && scopeProjectId != projectId) || !new ProjectAccessService(db).CanAccess(user, projectId))
            throw new CanvasCollaborationException("所选任务须属于同一个可访问的项目，并符合画布的项目范围。");
        return (projectId, selected.Select(id => owned[id]).ToList());
    }

    private static void RequireCurrentProjectTasks(List<AiProjectTask> tasks, CanvasCollaborationApproval request)
    {
        if (tasks.Where((task, index) => ProjectTaskFingerprint(task) != request.Tasks[index].TaskSnapshotSha256).Any())
            throw new CanvasCollaborationException("项目任务已变化，请重新选择任务并核对分工。", conflict: true);
    }

    private static string ProjectTaskKey(long id) => FormattableString.Invariant($"task:{id}");
    private static string ProjectTaskTitle(AiProjectTask task) => string.IsNullOrWhiteSpace(task.Title) ? "未命名任务" : task.Title.Trim();
    private static string ProjectTaskFingerprint(AiProjectTask task) => Hash(JsonSerializer.Serialize(new
    {
        task.Id, task.CodeProjectId, task.Title, task.Description, task.WorkItemId, task.UpdatedAt, task.ExternalUpdatedAt,
    }, Json));

    private static string TruncateProjectTaskText(string value, int limit)
        => value.Length <= limit ? value : value[..(char.IsHighSurrogate(value[limit - 1]) ? limit - 1 : limit)];
}
