using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    private const int MaxTaskReportCharacters = 5000;
    private const int MaxNamedDeliverableCharacters = 1800;
    private sealed record AgentDeliverable(string? Title, string? Kind, string? Markdown);
    internal sealed record DeliverableDocument(CanvasTaskDeliverable Metadata, string Markdown);

    internal static bool HasExpectedTaskOutput(Step step) => step.ExpectedDeliverable == null ||
        step.Deliverables is { Length: > 0 } || step.WriteArtifact is { DiffValid: true, Files.Count: > 0 };

    private static IEnumerable<DeliverableDocument> DescribeDeliverables(string reply, AgentReport? report)
    {
        var output = WithoutAgentFrame(reply);
        if (!string.IsNullOrWhiteSpace(output))
            yield return Deliverable("report", "任务报告", "report", Excerpt(output, MaxTaskReportCharacters));

        if (report?.Deliverables is not { Count: > 0 and <= 2 } items) yield break;
        for (var index = 0; index < items.Count; index++)
        {
            var item = items[index];
            if (item?.Title?.Trim() is not { Length: > 0 and <= 80 } title || title.Any(char.IsControl) ||
                item.Kind is not ("report" or "test_evidence") || item.Markdown?.Trim() is not { Length: > 0 } markdown) continue;
            yield return Deliverable(FormattableString.Invariant($"document-{index + 1}"), title, item.Kind,
                Excerpt(markdown, MaxNamedDeliverableCharacters));
        }
    }

    private static CanvasHandoffReply Excerpt(string text, int limit)
    {
        var length = Math.Min(text.Length, limit);
        if (length < text.Length && char.IsHighSurrogate(text[length - 1])) length--;
        return new(text[..length], length < text.Length);
    }

    private static DeliverableDocument Deliverable(string id, string title, string kind, CanvasHandoffReply content) =>
        new(new(id, title, kind, Hash(content.Output), content.Truncated), content.Output);

    private static DeliverableDocument[] ResolveDeliverables(string reply, IReadOnlyList<CanvasTaskDeliverable> expected)
    {
        var available = DescribeDeliverables(reply, ReadAgentReport(reply)).ToDictionary(item => item.Metadata.Id);
        return expected.Select(metadata => available.TryGetValue(metadata.Id, out var item) && item.Metadata == metadata
            ? item : throw MissingDeliverable()).ToArray();
    }

    internal static (CanvasHandoffReply Reply, DeliverableDocument[] Documents) ReadDispatchHandoff(ISqlSugarClient db, Plan plan, CanvasTaskHandoff source)
    {
        if (source.MessageId is not long messageId) throw MissingHandoff();
        var content = AgentReply(db, source.SessionId, messageId) ?? throw MissingHandoff();
        var reply = Excerpt(plan.CollectAgentReports ? WithoutAgentFrame(content) : content, MaxTaskReportCharacters);
        var documents = source.Deliverables is { Count: > 0 } expected ? ResolveDeliverables(content, expected) : [];
        return (reply, documents);
    }

    public CanvasTaskDeliverableContent ReadDeliverable(AuthenticatedUser user, string canvasId, string runId, string nodeId, int attempt, string id)
    {
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var row = db.Queryable<AiWorkCanvasCollaboration>().First(item => item.Id == runId && item.CanvasId == canvasId && item.UserId == user.Id)
            ?? throw MissingDeliverable();
        var plan = ReadPlan(row);
        if (!CanReadRunDetails(plan, ActiveProjectIds(db, user))) throw MissingDeliverable();
        var task = plan.Steps.SingleOrDefault(item => item.NodeId == nodeId) ?? throw MissingDeliverable();
        var previous = attempt > 0 && attempt <= task.PreviousAttempts.Count ? task.PreviousAttempts[attempt - 1] : null;
        var deliverables = attempt == task.Attempt ? task.Deliverables : previous?.Deliverables;
        var metadata = deliverables?.SingleOrDefault(item => item.Id == id) ?? throw MissingDeliverable();
        var sessionId = attempt == task.Attempt ? task.SessionId : previous?.SessionId;
        var messageId = attempt == task.Attempt ? task.MessageId : previous?.MessageId;
        if (sessionId == null || messageId == null || !db.Queryable<AiChatSession>().Any(session => session.Id == sessionId &&
            session.UserId == user.Id && !session.IsDeleted && !session.IsArchived && session.CodeProjectId == task.ProjectId))
            throw MissingDeliverable();
        var reply = AgentReply(db, sessionId, messageId.Value) ?? throw MissingDeliverable();
        return new(ResolveDeliverables(reply, [metadata]).Single().Markdown);
    }

    private static CanvasCollaborationException MissingDeliverable() =>
        new("该版本交付物不可用，请核对原会话及权限。", conflict: true);
}
