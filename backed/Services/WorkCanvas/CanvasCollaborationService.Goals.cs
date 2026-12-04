using System.Text.Json;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    public CanvasCollaborationRun ReviseGoal(AuthenticatedUser user, string canvasId, string runId, CanvasGoalRevisionRequest request)
    {
        if (!Guid.TryParseExact(request.CommandId, "N", out var commandId) || request.GoalVersion < 1 ||
            request.Text?.Trim() is not { Length: > 0 and <= 8000 } text)
            throw new CanvasCollaborationException("请输入 1 到 8000 字的运行目标。");

        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var command = commandId.ToString("N");
        for (var attempt = 0; attempt < 3; attempt++)
        {
            var row = db.Queryable<AiWorkCanvasCollaboration>().First(item => item.Id == runId && item.CanvasId == canvasId && item.UserId == user.Id)
                ?? throw new CanvasCollaborationException("协同运行不存在。");
            var plan = ReadPlan(row);
            var projects = ActiveProjectIds(db, user);
            if (plan.Scope == "lead" || !CanReadRunDetails(plan, projects))
                throw new CanvasCollaborationException("当前运行不可修改目标。");

            var previous = db.Queryable<AiWorkCanvasCollaborationEvent>()
                .First(item => item.CanvasId == canvasId && item.RunId == runId && item.GoalCommandId == command);
            if (previous?.GoalRevisionJson is { } recorded)
            {
                var known = JsonSerializer.Deserialize<CanvasGoalRevision>(recorded, Json)!;
                if (known.Text != text || known.Version != request.GoalVersion + 1)
                    throw new CanvasCollaborationException("此命令编号已用于另一份目标修订。", conflict: true);
                if (previous.RunVersion > row.Version) continue;
                return ToDto(row, plan, projects);
            }

            var version = plan.GoalRevision?.Version ?? 1;
            if (version != request.GoalVersion)
                throw new CanvasCollaborationException("运行目标已更新，请核对当前版本后再提交。", conflict: true);
            if (row.Status is not ("running" or "paused") || !plan.Steps.Any(step => step.Status == "pending"))
                throw new CanvasCollaborationException("只有运行中或已暂停的待领取任务可以采用修订目标。", conflict: true);
            if (text == (plan.GoalRevision?.Text ?? plan.Goal)) return ToDto(row, plan, projects);

            var author = string.IsNullOrWhiteSpace(user.Alias) ? user.Username : user.Alias;
            var revision = new CanvasGoalRevision(version + 1, text, author);
            var updated = plan with { GoalRevision = revision };
            var entry = new AiWorkCanvasCollaborationEvent
            {
                Kind = "run_goal_revised", Status = "published", GoalCommandId = command, GoalVersion = revision.Version,
                GoalRevisionJson = JsonSerializer.Serialize(revision, Json)
            };
            if (SaveAndWake(db, row, updated, row.Status, entry)) return ToDto(row, updated, projects);
        }
        throw StateChanged();
    }
}
