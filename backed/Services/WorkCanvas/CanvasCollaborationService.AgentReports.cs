using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    private const string AgentFrameMarker = "```canvas-events";
    private const int MaxAgentFrameCharacters = 50000;
    private sealed record AgentNote(string Kind, string Text);
    private sealed record AgentReport(IReadOnlyList<AgentNote?>? Notes, string? Announcement,
        [property: JsonPropertyName("proposed_tasks")] IReadOnlyList<AgentProposedTask?>? ProposedTasks,
        [property: JsonPropertyName("task_dependencies")] IReadOnlyList<AgentDependencyAddition?>? TaskDependencies,
        [property: JsonPropertyName("area_notes")] IReadOnlyList<string?>? AreaNotes,
        IReadOnlyList<AgentDeliverable?>? Deliverables);
    internal sealed record AgentReportResult(CanvasAnnouncement? Announcement, IReadOnlyList<AgentDependencyAddition?>? TaskDependencies);

    internal static void DescribeAgentReport(StringBuilder message, Plan plan, Step step)
    {
        var mayAnnounce = plan.AnnouncementLeadNodeId == step.NodeId;
        message.AppendLine().AppendLine("正常回复写在前面。如有要发布的进展、提问或交接，在回复末尾另起一行添加 canvas-events 代码块。协作记录会显示在本次运行动态，最多 3 条。")
            .AppendLine("可用记录类型为 progress、question、handoff。记录和公告仅用于协同，不会改变任务范围、权限或派单条件。");
        message.AppendLine("正文以 Markdown 写明结论、依据和未完成项，平台会将它登记为任务报告。需要单独交接时，在 canvas-events 的 deliverables 中补充最多 2 项，每项包含 title、kind 和 markdown。kind 使用 report 或 test_evidence，每项正文最多 1800 字。测试证据写明实际执行的命令、结果及未验证范围。")
            .AppendLine("deliverables 示例：" + """[{"title":"测试记录","kind":"test_evidence","markdown":"- 命令：...\n- 结果：..."}]""");
        if (mayAnnounce)
            message.AppendLine("你是本次获准代发公告的 Lead。必要时可在同一代码块的 announcement 字段写一条后续任务可参考的团队公告，最长 2000 字。");
        if (step.Area != null)
            message.AppendLine("如有供本区后续任务领取的补充资料，可用 area_notes 提交最多两条字符串，每条最多 1600 字。平台按已批准区域追加，正文中的区域名称不会改变写入范围。");
        if (CanProposeSubtasks(plan, step))
            message.AppendLine($"如需追加工作，可给 proposed_tasks 添加最多 3 项建议，每项填写 title、instruction 和 expected_deliverable，等用户审核后再执行。预期交付最多 {MaxExpectedDeliverableCharacters} 字。不要为建议指定权限或仓库。");
        if (plan.DependencyLeadNodeId == step.NodeId)
        {
            message.AppendLine("你已获准为本次运行尚未领取的任务增加前置依赖。可用 task_dependencies，每项填 node_id 和 add_depends_on 数组。数组中的 ID 必须来自以下已批准任务。")
                .AppendLine(JsonSerializer.Serialize(plan.Steps.Select(task => new { node_id = task.NodeId, task.Title, task.Status, depends_on = task.Dependencies }), Json));
        }
        message.AppendLine(AgentFrameMarker)
            .AppendLine(mayAnnounce ? """{"notes":[{"kind":"handoff","text":"本轮交接摘要"}],"announcement":"团队需要知道的进展"}"""
                : """{"notes":[{"kind":"handoff","text":"本轮交接摘要"}]}""")
            .AppendLine("```");
    }

    internal static AgentReportResult? CollectAgentReport(ISqlSugarClient db, AuthenticatedUser actor, Plan plan, Step step,
        List<AiWorkCanvasCollaborationEvent> events)
    {
        if (step.MessageId == null || (step.ProjectId is long project && !new ProjectAccessService(db).CanAccess(actor, project)) ||
            !db.Queryable<AiChatSession>().Any(session => session.Id == step.SessionId && session.UserId == actor.Id && !session.IsDeleted &&
                !session.IsArchived && session.CodeProjectId == step.ProjectId)) return null;
        var reply = AgentReply(db, step.SessionId, step.MessageId.Value);
        if (reply == null) return null;
        var report = ReadAgentReport(reply);
        var files = DescribeDeliverables(reply, report).ToArray();
        step.Deliverables = files.Select(item => item.Metadata).ToArray();
        if (plan.AreaFiles) PublishAreaDeliverables(plan, step, files, events);
        if (!HasExpectedTaskOutput(step) || report == null || report.Notes is { Count: > 3 }) return null;

        if (report.Notes != null)
        {
            for (var index = 0; index < report.Notes.Count; index++)
            {
                var item = report.Notes[index];
                if (item?.Kind is not ("progress" or "question" or "handoff") || item.Text?.Trim() is not { Length: > 0 and <= MaxNoteCharacters } text)
                    continue;
                var id = Hash(FormattableString.Invariant($"agent-note:{step.CommandId}:{index}"));
                var note = new NotePayload(item.Kind, text, step.Title, step.SessionId, id, step.Agent, step.MessageId, AuthoredByAgent: true);
                events.Add(TaskNoteEvent(step, id, note));
            }
        }
        CollectSubtaskProposals(plan, step, report.ProposedTasks, events);
        CollectAreaNotes(plan, step, report.AreaNotes, events);
        var dependencies = plan.DependencyLeadNodeId == step.NodeId ? report.TaskDependencies : null;
        if (plan.AnnouncementLeadNodeId != step.NodeId || report.Announcement?.Trim() is not { Length: > 0 and <= 2000 } body)
            return new(null, dependencies);
        var announcement = new CanvasAnnouncement((plan.CurrentAnnouncement?.Version ?? 0) + 1, body, NoteExcerpt(step.Title, 128), DateTime.UtcNow, step.Agent);
        events.Add(new AiWorkCanvasCollaborationEvent
        {
            Kind = "run_announcement_published", Status = "published", NodeId = step.NodeId, NodeTitle = step.Title, Attempt = step.Attempt,
            AnnouncementVersion = announcement.Version, AnnouncementText = body, AnnouncementAuthor = announcement.Author,
            AnnouncementAgent = step.Agent, OccurredAt = announcement.PublishedAt,
        });
        return new(announcement, dependencies);
    }

    private static string? AgentReply(ISqlSugarClient db, string sessionId, long messageId) => db.Queryable<AiChatMessage>()
        .Where(message => message.Id == messageId && message.SessionId == sessionId && message.Role == "assistant")
        .Select(message => message.Content).First();

    private static string? AgentReply(ISqlSugarClient db, Step step) =>
        step.MessageId is long id ? AgentReply(db, step.SessionId, id) : null;

    private static AgentReport? ReadAgentReport(string reply)
    {
        if (FindAgentFrame(reply) is not { Length: > 0 and <= MaxAgentFrameCharacters } frame) return null;
        try { return JsonSerializer.Deserialize<AgentReport>(reply.AsSpan(frame.Body, frame.Length), Json); }
        catch (JsonException) { return null; }
    }

    internal static string WithoutAgentFrame(string reply) => FindAgentFrame(reply) is { } frame ? reply[..frame.Start].TrimEnd() : reply;

    private static (int Start, int Body, int Length)? FindAgentFrame(string reply)
    {
        var content = reply.AsSpan().TrimEnd();
        if (!content.EndsWith("\n```", StringComparison.Ordinal)) return null;
        var previousLine = content.LastIndexOf("\n" + AgentFrameMarker, StringComparison.Ordinal);
        var start = previousLine >= 0 ? previousLine + 1 : content.StartsWith(AgentFrameMarker, StringComparison.Ordinal) ? 0 : -1;
        if (start < 0) return null;
        var body = start + AgentFrameMarker.Length;
        if (content[body..].StartsWith("\r\n", StringComparison.Ordinal)) body += 2;
        else if (content[body..].StartsWith("\n", StringComparison.Ordinal)) body++;
        else return null;
        var end = content.Length - 4;
        return (start, body, Math.Max(0, end - body));
    }
}
