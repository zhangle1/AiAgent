using System.Text.Json;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    internal sealed record AreaFileResult(bool Success, string Text);

    internal static bool HasAreaFileAccess(ISqlSugarClient database, ChatCompleteRequest request)
    {
        using var db = database.CopyNew();
        return FindAreaFileAttempt(db, request) != null;
    }

    internal static AreaFileResult UseAreaFiles(ISqlSugarClient database, ChatCompleteRequest request, string callId, JsonElement args)
    {
        if (args.ValueKind != JsonValueKind.Object || callId.Length is < 1 or > 200)
            return new(false, "区域文件参数无效。");
        var action = StringArgument(args, "action");
        var requestedArea = CleanArea(StringArgument(args, "area"));
        var requestedTask = StringArgument(args, "task");
        using var db = database.CopyNew();

        for (var retry = 0; retry < 3; retry++)
        {
            if (FindAreaFileAttempt(db, request) is not { } access) return new(false, "本次任务已结束或区域权限不可用。");
            var (row, plan, step) = access;
            var visibleAreas = (step.ReadAreas ?? []).Append(step.Area!).ToHashSet(StringComparer.Ordinal);
            if (requestedArea != null && !visibleAreas.Contains(requestedArea)) return new(false, "本次任务无权读取该区域。");
            var sourceTasks = plan.Steps.Where(task => task.Area != null && visibleAreas.Contains(task.Area) &&
                (requestedArea == null || task.Area == requestedArea)).ToArray();
            var source = requestedTask == null ? null : sourceTasks.SingleOrDefault(task => task.NodeId == requestedTask);
            if (requestedTask != null && source == null) return new(false, "本次任务无权读取该区域任务。");
            var selectedArea = requestedArea ?? source?.Area;
            var notes = plan.AreaNotes.Where(note => visibleAreas.Contains(note.Area) &&
                (selectedArea == null || selectedArea == note.Area) && (source == null || source.NodeId == note.SourceNodeId));

            switch (action)
            {
                case "tasks":
                    return AreaFileJson(new { Areas = visibleAreas.Order(StringComparer.Ordinal), Tasks = (source == null ? sourceTasks : [source])
                        .Select(task => new { Task = task.NodeId, task.Area, task.Title, task.Status,
                            Files = plan.AreaNotes.Where(note => note.Area == task.Area && note.SourceNodeId == task.NodeId)
                                .Select(NoteFile).Distinct(StringComparer.Ordinal).Count() }) });
                case "search":
                {
                    var query = StringArgument(args, "query")?.Trim();
                    if (query?.Length > 120) return new(false, "搜索关键词不能超过 120 字。");
                    var matches = notes.GroupBy(note => (note.Area, Task: note.SourceNodeId, File: NoteFile(note)))
                        .Where(group => string.IsNullOrEmpty(query) || group.Key.File.Contains(query, StringComparison.OrdinalIgnoreCase) ||
                            group.Any(note => note.Text.Contains(query, StringComparison.OrdinalIgnoreCase)))
                        .OrderBy(group => group.Key.Area, StringComparer.Ordinal).ThenBy(group => group.Key.File, StringComparer.Ordinal)
                        .Select(group => new { group.Key.Area, group.Key.Task, group.Key.File, Version = group.Max(note => note.Version), Entries = group.Count() })
                        .Take(21).ToArray();
                    return AreaFileJson(new { Areas = visibleAreas.Order(StringComparer.Ordinal), Files = matches.Take(20), HasMore = matches.Length > 20 });
                }
                case "read":
                {
                    var area = selectedArea ?? step.Area!;
                    if (StringArgument(args, "file") is not { } name || MarkdownFile(name) is not { } file)
                        return new(false, "请提供要读取的 Markdown 文件名。");
                    var after = 0;
                    if (args.TryGetProperty("after", out var cursor) &&
                        (cursor.ValueKind != JsonValueKind.Number || !cursor.TryGetInt32(out after) || after < 0))
                        return new(false, "文件游标必须是非负整数。");
                    var entries = notes.Where(note => note.Area == area && NoteFile(note) == file && note.Version > after)
                        .OrderBy(note => note.Version).Take(5).ToArray();
                    return AreaFileJson(new { Area = area, Task = requestedTask, File = file, Entries = entries.Take(4)
                        .Select(note => new { note.Text, note.Version, note.Author, Task = note.SourceNodeId }),
                        NextAfter = entries.Take(4).LastOrDefault()?.Version ?? after, HasMore = entries.Length > 4 });
                }
                case "append":
                {
                    if (requestedArea != null && requestedArea != step.Area)
                        return new(false, "本次任务只可追加到获批的写入区域。");
                    if (requestedTask != null && requestedTask != step.NodeId)
                        return new(false, "本次任务只可追加到自己的任务文件。");
                    if (StringArgument(args, "file") is not { } name || MarkdownFile(name) is not { } file ||
                        StringArgument(args, "markdown")?.Trim() is not { Length: > 0 and <= 1600 } markdown)
                        return new(false, "请提供 Markdown 文件名和 1 到 1600 字的正文。");
                    var id = Hash($"area-file:{step.CommandId}:{callId}");
                    if (plan.AreaNotes.SingleOrDefault(note => note.Id == id) is { } existing)
                        return NoteFile(existing) == file && existing.Text == markdown
                            ? AreaFileJson(new { existing.Area, File = file, existing.Version })
                            : new(false, "同一个工具调用已使用不同内容写入。");
                    if (!CanAppendAreaFile(plan)) return new(false, $"本次运行的区域文件已达到 {MaxAreaAppends} 条追加记录。");
                    var now = DateTime.UtcNow;
                    var note = new CanvasAreaNote(id, step.Area!, LatestAreaVersion(plan, step.Area!) + 1, markdown, step.Title,
                        now, step.NodeId, step.Attempt, file);
                    plan.AreaNotes.Add(note);
                    if (Save(db, row, plan, row.Status, new()
                        { Kind = "area_note_added", Status = "published", NodeId = step.NodeId, NodeTitle = step.Title, Attempt = step.Attempt, OccurredAt = now },
                        requireOpenCanvas: true))
                        return AreaFileJson(new { note.Area, File = file, note.Version });
                    break;
                }
                default:
                    return new(false, "可用操作为 tasks、search、read 或 append。");
            }
        }
        return new(false, "区域文件正在更新，请重试。");
    }

    private static (AiWorkCanvasCollaboration Row, Plan Plan, Step Step)? FindAreaFileAttempt(
        ISqlSugarClient db, ChatCompleteRequest request)
    {
        if (request.RuntimeUserId is not { } userId || request.CommandId is not { } commandId) return null;
        var candidates = db.Queryable<AiWorkCanvasCollaboration>().Where(row => row.UserId == userId &&
            (row.Status == "running" || row.Status == "paused") && row.PlanJson.Contains(commandId)).ToList();
        foreach (var row in candidates)
        {
            var plan = ReadPlan(row);
            if (FindRunningCommand(plan, request) is not { Area: not null, Agent: "codex" } step ||
                step.CommandId != commandId || !CanvasAvailable(db, userId, row.CanvasId)) continue;
            var user = CanvasCollaborationWorkspaces.CurrentUser(db, userId);
            if (!CanReadRunDetails(plan, ActiveProjectIds(db, user)) ||
                !db.Queryable<AiChatSession>().Any(session => session.Id == step.SessionId && session.UserId == userId &&
                    session.CodeProjectId == step.ProjectId && !session.IsDeleted && !session.IsArchived)) return null;
            return (row, plan, step);
        }
        return null;
    }

    private static AreaFileResult AreaFileJson(object value) => new(true, JsonSerializer.Serialize(value, Json));

    private static string? StringArgument(JsonElement args, string name) =>
        args.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
