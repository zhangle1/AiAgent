using System.Text.Json;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using SqlSugar;

namespace AiAgent.Backend.Services.WorkCanvas;

public sealed partial class CanvasCollaborationService
{
    private const int MaxNoteCharacters = 4000;
    private sealed record NotePayload(string Kind, string Text, string Author, string SessionId, string RequestHash,
        string? SourceAgent, long? SourceMessageId, bool AuthoredByAgent = false);

    public CanvasCollaborationNote PublishNote(AuthenticatedUser user, string canvasId, string runId, string nodeId, CanvasNoteRequest request)
    {
        var text = request.Text?.Trim();
        if (!Guid.TryParseExact(request.CommandId, "N", out var command) || request.Attempt < 1 ||
            request.Kind is not ("progress" or "question" or "handoff") ||
            (request.FromReply ? !string.IsNullOrEmpty(text) : text is not { Length: > 0 and <= MaxNoteCharacters }))
            throw new CanvasCollaborationException("请选择记录类型，填写 1 到 4000 字，或引用该次任务的 Agent 回复。");

        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var noteId = Hash($"{user.Id}:{canvasId}:{runId}:{command:N}");
        var fingerprint = Hash(JsonSerializer.Serialize(new { nodeId, request.Attempt, request.Kind, request.FromReply, text }, Json));
        for (var retry = 0; retry < 3; retry++)
        {
            var row = db.Queryable<AiWorkCanvasCollaboration>().First(item => item.Id == runId && item.CanvasId == canvasId && item.UserId == user.Id)
                ?? throw new CanvasCollaborationException("协同运行不存在。");
            var plan = ReadPlan(row);
            var step = RequireTaskForAction(db, user, plan, new(row.Version, "note", nodeId));
            var prior = db.Queryable<AiWorkCanvasCollaborationEvent>().First(item => item.CanvasId == canvasId && item.NoteId == noteId);
            if (prior != null)
            {
                var payload = JsonSerializer.Deserialize<NotePayload>(prior.NoteJson!, Json)!;
                if (payload.RequestHash != fingerprint)
                    throw new CanvasCollaborationException("此记录编号已用于其他内容。", conflict: true);
                return ToNote(noteId, payload);
            }
            if (step.Attempt != request.Attempt) throw StateChanged();

            var body = request.FromReply ? NoteFromReply(db, step) : text!;
            var author = string.IsNullOrWhiteSpace(user.Alias) ? user.Username : user.Alias;
            var note = new NotePayload(request.Kind, body, author, step.SessionId, fingerprint,
                request.FromReply ? step.Agent : null, request.FromReply ? step.MessageId : null);
            var entry = TaskNoteEvent(step, noteId, note);
            if (Save(db, row, plan, row.Status, entry, requireOpenCanvas: true)) return ToNote(noteId, note);
        }
        throw StateChanged();
    }

    public IReadOnlyList<CanvasNoteSummary> ListNotes(AuthenticatedUser user, string canvasId, long? projectId)
    {
        using var db = database.CopyNew();
        EnsureCanvas(db, user.Id, canvasId);
        var projects = ActiveProjectIds(db, user).ToArray();
        if (projectId.HasValue && !projects.Contains(projectId.Value)) throw UnavailableNote();
        var rows = db.Queryable<AiWorkCanvasCollaborationEvent>()
            .Where(item => item.CanvasId == canvasId && item.NoteId != null &&
                (item.NoteProjectId == null || projects.Contains(item.NoteProjectId.Value)))
            .WhereIF(projectId.HasValue, item => item.NoteProjectId == projectId)
            .OrderByDescending(item => item.Sequence).Take(100).ToList();
        var readable = ReadableNotes(db, user, rows, projects.ToHashSet());
        return rows.Where(row => readable.ContainsKey(row.Sequence)).Select(row =>
        {
            var note = readable[row.Sequence];
            return new CanvasNoteSummary(note.Id, note.Kind, note.Author, row.Sequence, NoteExcerpt(note.Text, 160),
                row.NodeTitle ?? "任务", row.NoteProjectId);
        }).Take(50).ToList();
    }

    internal static (CanvasCollaborationNote Note, AiWorkCanvasCollaborationEvent Entry, string SessionId) ReadNoteForMaterial(
        ISqlSugarClient db, AuthenticatedUser user, string canvasId, string? id)
    {
        if (id is not { Length: 64 } || !id.All(Uri.IsHexDigit) || !CanvasAvailable(db, user.Id, canvasId)) throw UnavailableNote();
        var key = id.ToUpperInvariant();
        var row = db.Queryable<AiWorkCanvasCollaborationEvent>().First(item => item.CanvasId == canvasId && item.NoteId == key)
            ?? throw UnavailableNote();
        var readable = ReadableNotes(db, user, [row], ActiveProjectIds(db, user));
        if (!readable.TryGetValue(row.Sequence, out var note)) throw UnavailableNote();
        return (note, row, JsonSerializer.Deserialize<NotePayload>(row.NoteJson!, Json)!.SessionId);
    }

    private static Dictionary<long, CanvasCollaborationNote> ReadableNotes(ISqlSugarClient db, AuthenticatedUser user,
        IEnumerable<AiWorkCanvasCollaborationEvent> rows, HashSet<long> projects)
    {
        var notes = rows.Where(row => row.NoteId != null && row.NoteJson != null &&
                (row.NoteProjectId is not long project || projects.Contains(project)))
            .Select(row => (Row: row, Payload: JsonSerializer.Deserialize<NotePayload>(row.NoteJson!, Json)!)).ToArray();
        if (notes.Length == 0) return [];
        var ids = notes.Select(item => item.Payload.SessionId).Distinct().ToArray();
        var sessions = db.Queryable<AiChatSession>().Where(session => ids.Contains(session.Id) && session.UserId == user.Id &&
            !session.IsArchived && !session.IsDeleted).Select(session => new { session.Id, session.CodeProjectId }).ToList()
            .ToDictionary(session => session.Id, session => session.CodeProjectId);
        return notes.Where(item => sessions.TryGetValue(item.Payload.SessionId, out var projectId) && projectId == item.Row.NoteProjectId)
            .ToDictionary(item => item.Row.Sequence, item => ToNote(item.Row.NoteId!, item.Payload));
    }

    private static string NoteFromReply(ISqlSugarClient db, Step step)
    {
        var reply = AgentReply(db, step);
        reply = reply == null ? null : WithoutAgentFrame(reply).Trim();
        if (string.IsNullOrWhiteSpace(reply)) throw new CanvasCollaborationException("这次任务没有可引用的已保存 Agent 回复。", conflict: true);
        return NoteExcerpt(reply, MaxNoteCharacters);
    }

    private static string NoteExcerpt(string text, int limit) => text.Length <= limit ? text :
        text[..(char.IsHighSurrogate(text[limit - 2]) ? limit - 2 : limit - 1)] + "…";

    private static CanvasCollaborationNote ToNote(string id, NotePayload payload)
        => new(id, payload.Kind, payload.Text, payload.Author, payload.SourceAgent, payload.AuthoredByAgent);

    private static AiWorkCanvasCollaborationEvent TaskNoteEvent(Step step, string id, NotePayload payload) => new()
    {
        Kind = "task_note_added", Status = "recorded", NodeId = step.NodeId, NodeTitle = step.Title,
        Attempt = step.Attempt, NoteId = id, NoteProjectId = step.ProjectId, NoteJson = JsonSerializer.Serialize(payload, Json),
    };

    private static CanvasCollaborationException UnavailableNote() => new("协作记录不存在或已不可访问。", conflict: true);
}
