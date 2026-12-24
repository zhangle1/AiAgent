using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Memory;
using AiAgent.Backend.Services.KunBuddy;
using Microsoft.Extensions.Logging;
using SqlSugar;
using System.Text.Json;

namespace AiAgent.Backend.Services.Chat;

public interface IChatSessionService
{
    void PrepareCommandSession(AuthenticatedUser user, ChatCompleteRequest request);
    Task<ChatSessionSummaryDto> CreateEmptyAsync(AuthenticatedUser user, long projectId, string? title, CancellationToken cancellationToken);
    Task<ChatSessionSummaryDto> CreateDraftAsync(AuthenticatedUser user, long projectId, string title, string draftContent, IReadOnlyList<ChatImageAttachmentDto> imageAttachments, string? imageWarning, CancellationToken cancellationToken);
    Task RecordUserMessageAsync(AuthenticatedUser user, ChatCompleteRequest request, CancellationToken cancellationToken);
    Task RecordAssistantMessageAsync(AuthenticatedUser user, ChatCompleteRequest request, string content, string? thinking, object? citations, string? modelId, string? model, CancellationToken cancellationToken);
    Task<List<ChatSessionSummaryDto>> ListAsync(AuthenticatedUser user, int limit, CancellationToken cancellationToken, bool? reading = null);
    Task<ChatSessionDetailDto?> GetAsync(AuthenticatedUser user, string sessionId, CancellationToken cancellationToken, long? afterMessageId = null,
        int? limit = null, long? beforeMessageId = null, long? fromMessageId = null);
    Task<List<ChatQuestionDto>?> QuestionsAsync(AuthenticatedUser user, string sessionId, long beforeMessageId, CancellationToken cancellationToken);
    Task<bool> RenameAsync(AuthenticatedUser user, string sessionId, string title, CancellationToken cancellationToken);
    Task<bool> ArchiveAsync(AuthenticatedUser user, string sessionId, CancellationToken cancellationToken);
    Task<bool> DeleteAsync(AuthenticatedUser user, string sessionId, CancellationToken cancellationToken);
    Task<bool> ReorderAsync(AuthenticatedUser user, IReadOnlyList<string> sessionIds, CancellationToken cancellationToken);
    Task<bool> UpdateMetadataAsync(AuthenticatedUser user, string sessionId, UpdateChatSessionMetaRequest request, CancellationToken cancellationToken);
    Task<List<ChatProjectPreferenceDto>> ListProjectPreferencesAsync(AuthenticatedUser user, CancellationToken cancellationToken);
    Task<bool> UpdateProjectPreferenceAsync(AuthenticatedUser user, long projectId, UpdateChatProjectPreferenceRequest request, CancellationToken cancellationToken);
    Task<ChatSidebarPreferenceDto> GetSidebarPreferenceAsync(AuthenticatedUser user, CancellationToken cancellationToken);
    Task<bool> UpdateSidebarPreferenceAsync(AuthenticatedUser user, UpdateChatSidebarPreferenceRequest request, CancellationToken cancellationToken);
}

public sealed class ChatSessionService : IChatSessionService
{
    private readonly ISqlSugarClient _db;
    private readonly IChatImageAttachmentService _attachments;
    private readonly IChatFileAttachmentService _fileAttachments;
    private readonly IProjectAccessService _projectAccess;
    private readonly IMemoryService _memory;
    private readonly KunBuddySessionService _sessionArchive;
    private readonly ILogger<ChatSessionService> _logger;
    public ChatSessionService(ISqlSugarClient db, IChatImageAttachmentService attachments, IChatFileAttachmentService fileAttachments, IProjectAccessService projectAccess, IMemoryService memory, KunBuddySessionService sessionArchive, ILogger<ChatSessionService> logger)
    {
        _db = db;
        _attachments = attachments;
        _fileAttachments = fileAttachments;
        _projectAccess = projectAccess;
        _memory = memory;
        _sessionArchive = sessionArchive;
        _logger = logger;
    }

    public Task<ChatSessionSummaryDto> CreateEmptyAsync(AuthenticatedUser user, long projectId, string? title, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!_projectAccess.CanAccess(user, projectId)) throw new InvalidOperationException("The selected code project is unavailable for this account.");

        var normalizedTitle = string.IsNullOrWhiteSpace(title) ? "新会话" : title.Trim()[..Math.Min(title.Trim().Length, 160)];
        var now = DateTime.UtcNow;
        var session = new AiChatSession { Id = Guid.NewGuid().ToString("N"), UserId = user.Id, Title = normalizedTitle, CodeProjectId = projectId, SortOrder = NextSortOrder(user.Id), CreatedAt = now, UpdatedAt = now };
        _db.Insertable(session).ExecuteCommand();
        var project = _db.Queryable<AiCodeProject>().First(item => item.Id == projectId && !item.IsDeleted);
        return Task.FromResult(ToSummary(session, [], project));
    }

    public Task<ChatSessionSummaryDto> CreateDraftAsync(AuthenticatedUser user, long projectId, string title, string draftContent, IReadOnlyList<ChatImageAttachmentDto> imageAttachments, string? imageWarning, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!_projectAccess.CanAccess(user, projectId)) throw new InvalidOperationException("The selected code project is unavailable for this account.");

        var normalizedTitle = string.IsNullOrWhiteSpace(title) ? "新会话" : title.Trim()[..Math.Min(title.Trim().Length, 160)];
        var now = DateTime.UtcNow;
        var session = new AiChatSession
        {
            Id = Guid.NewGuid().ToString("N"),
            UserId = user.Id,
            Title = normalizedTitle,
            CodeProjectId = projectId,
            SortOrder = NextSortOrder(user.Id),
            CreatedAt = now,
            UpdatedAt = now,
            PreferencesJson = JsonSerializer.Serialize(new
            {
                draft = new
                {
                    content = draftContent,
                    image_attachments = imageAttachments,
                    image_warning = string.IsNullOrWhiteSpace(imageWarning) ? null : imageWarning
                }
            })
        };
        _db.Insertable(session).ExecuteCommand();
        var project = _db.Queryable<AiCodeProject>().First(item => item.Id == projectId && !item.IsDeleted);
        return Task.FromResult(ToSummary(session, [], project));
    }

    public void PrepareCommandSession(AuthenticatedUser user, ChatCompleteRequest request)
    {
        // Recovery must only read existing commands; legacy and goal requests keep their own lifecycle.
        if (request.RecoverOnly || request.Goal != null || string.IsNullOrWhiteSpace(request.CommandId)) return;
        var sessionId = request.SessionId;
        if (string.IsNullOrWhiteSpace(sessionId) || sessionId.Length > 64 || sessionId != sessionId.Trim())
            throw new InvalidOperationException("Invalid command session identity.");
        if (request.RuntimeUserId != user.Id) throw new UnauthorizedAccessException();
        using var db = _db.CopyNew();
        var session = db.Queryable<AiChatSession>().InSingle(sessionId);
        if (session != null)
        {
            if (session.UserId != user.Id || session.IsDeleted || session.IsArchived) throw new UnauthorizedAccessException();
            return;
        }
        var projectId = ResolveProjectId(user, request.CodeProjectId);
        ValidateRepositoryScope(user, projectId, request.CodeRepositoryNames);
        // Only establish identity here. History, attachments and preferences remain after command admission.
        session = new AiChatSession { Id = sessionId, UserId = user.Id, Title = MakeTitle(request.Message), CodeProjectId = projectId };
        try { db.Insertable(session).ExecuteCommand(); }
        catch
        {
            // A concurrent first message may have won the primary-key insert.
            var winner = db.Queryable<AiChatSession>().InSingle(sessionId);
            if (winner == null || winner.UserId != user.Id || winner.IsDeleted || winner.IsArchived) throw;
        }
    }

    public async Task RecordUserMessageAsync(AuthenticatedUser user, ChatCompleteRequest request, CancellationToken cancellationToken)
    {
        var session = EnsureSession(user, request);
        // Native agents can resume their own history. Explicitly close historical skill instructions
        // when the current request has no selection; do not append any catalog or skill body.
        if (request.SkillInvocation is null && request.SkillInvocations.Count == 0 && _db.Queryable<AiChatMessage>()
            .Where(item => item.SessionId == session.Id && item.Role == "user" && item.MetadataJson != null
                && (item.MetadataJson.Contains("\"skill_snapshot\":{") || item.MetadataJson.Contains("\"skill_snapshots\":[{"))).Any())
        {
            var current = string.IsNullOrWhiteSpace(request.ServerPromptMessage) ? request.Message : request.ServerPromptMessage;
            request.ServerPromptMessage = $"此前选择的技能流程已结束。本轮是普通聊天，请仅处理当前要求，不延续历史技能指令。\n\n{current}";
        }
        var attachments = request.AttachmentIds.Count == 0
            ? new List<ResolvedChatImageAttachment>()
            : await _attachments.PersistForSessionAsync(user, session.Id, request.AttachmentIds, cancellationToken);
        var documentAttachments = request.DocumentAttachmentIds.Count == 0
            ? new List<ResolvedChatFileAttachment>()
            : await _fileAttachments.PersistForSessionAsync(user, session.Id, request.DocumentAttachmentIds, cancellationToken);
        var toExtract = documentAttachments.Where(item => !request.OriginalDocumentIds.Contains(item.Attachment.Id)).ToList();
        Dictionary<string, string> extractionIds = new();
        if (toExtract.Count > 0)
        {
            try { extractionIds = await _fileAttachments.PersistExtractionFilesAsync(user, session.Id, toExtract, cancellationToken); }
            catch (Exception ex) when (ChatOriginalFiles.ConversionFailed(ex, cancellationToken))
            {
                foreach (var item in toExtract) request.OriginalDocumentIds.Add(item.Attachment.Id);
            }
        }
        // Files have moved from temporary storage. Only these final, server-resolved paths are valid for Codex.
        foreach (var item in documentAttachments)
        {
            if (request.OriginalDocumentIds.Contains(item.Attachment.Id)) item.Attachment.ExtractionStatus = "original";
        }
        request.OriginalDocumentContext = ChatOriginalFiles.Prompt(documentAttachments.Where(item =>
            request.OriginalDocumentIds.Contains(item.Attachment.Id)));
        foreach (var item in documentAttachments)
        {
            if (extractionIds.TryGetValue(item.Attachment.Id, out var extractionId)) item.Attachment.ExtractionId = extractionId;
        }
        if (attachments.Count > 0) request.LocalImagePaths = attachments.Select(item => item.LocalPath).ToList();
        var metadata = request.Goal is null && request.ResolvedSkillSnapshot is null && request.ResolvedSkillSnapshots.Count == 0 && attachments.Count == 0 && documentAttachments.Count == 0 && request.ResolvedProjectReferences.Count == 0 && request.ResolvedMarkdownDocumentReferences.Count == 0
            ? null
            : JsonSerializer.Serialize(new
            {
                goal = request.Goal,
                skill_invocation = request.SkillInvocation,
                skill_snapshot = request.ResolvedSkillSnapshot,
                skill_invocations = request.SkillInvocations,
                skill_snapshots = request.ResolvedSkillSnapshots,
                attachments = attachments.Select(item => item.Attachment).ToList(),
                document_attachments = documentAttachments.Select(item => item.Attachment).ToList(),
                project_references = request.ResolvedProjectReferences.Select(item => new { project_id = item.ProjectId, display_name = item.DisplayName }).ToList(),
                markdown_document_references = request.ResolvedMarkdownDocumentReferences.Select(item => new { repository_name = item.RepositoryName, path = item.Path }).ToList()
            });
        _db.Insertable(new AiChatMessage { SessionId = session.Id, Role = "user", Content = request.Message.Trim(), MetadataJson = metadata }).ExecuteCommand();
        session.UpdatedAt = DateTime.UtcNow;
        session.SortOrder = NextSortOrder(user.Id);
        _db.Updateable(session).UpdateColumns(x => new { x.Title, x.PreferencesJson, x.CodeProjectId, x.SortOrder, x.UpdatedAt }).ExecuteCommand();
        if (!Reading.ReadingSession.IsReading(session.Id))
            await _memory.RecordObservationAsync(user, session.CodeProjectId, session.Id, "user_message", request.Message, cancellationToken);
    }

    public async Task RecordAssistantMessageAsync(AuthenticatedUser user, ChatCompleteRequest request, string content, string? thinking, object? citations, string? modelId, string? model, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.SessionId)) return;
        var session = _db.Queryable<AiChatSession>().First(x => x.Id == request.SessionId && x.UserId == user.Id && !x.IsDeleted);
        if (session == null) return;
        var insert = _db.Insertable(new AiChatMessage
        {
            SessionId = session.Id,
            Role = "assistant",
            Content = content,
            Thinking = string.IsNullOrWhiteSpace(thinking) ? null : thinking,
            CitationsJson = citations == null ? null : JsonSerializer.Serialize(citations),
            MetadataJson = JsonSerializer.Serialize(new
            {
                model_id = modelId,
                model,
                image_ocr = request.ImageOcrResults.Count == 0
                    ? null
                    : request.ImageOcrResults.Select(item => new
                    {
                        attachment_id = item.AttachmentId,
                        ocr_used = true,
                        engine = item.Engine,
                        language = item.Language,
                        confidence = item.Confidence,
                        elapsed_ms = item.ElapsedMs,
                        cached = item.FromCache,
                        truncated = item.Truncated
                    }).ToList()
            })
        });
        if (string.IsNullOrWhiteSpace(request.CommandId)) insert.ExecuteCommand();
        else request.SavedAssistantMessageId = insert.ExecuteReturnBigIdentity();
        _db.Updateable<AiChatSession>().SetColumns(x => x.UpdatedAt == DateTime.UtcNow).Where(x => x.Id == session.Id).ExecuteCommand();
        if (Reading.ReadingSession.IsReading(session.Id)) return;
        try
        {
            await _sessionArchive.SyncPlatformSessionAsync(user, session.Id, CancellationToken.None);
        }
        catch (Exception exception)
        {
            _logger.LogWarning(exception, "Platform chat session archive failed. SessionId={SessionId} UserId={UserId}", session.Id, user.Id);
        }
        await _memory.RecordObservationAsync(user, session.CodeProjectId, session.Id, "assistant_message", content, cancellationToken);
    }

    public Task<List<ChatSessionSummaryDto>> ListAsync(AuthenticatedUser user, int limit, CancellationToken cancellationToken, bool? reading = null)
    {
        var query = _db.Queryable<AiChatSession>().Where(x => x.UserId == user.Id && !x.IsDeleted && !x.IsArchived);
        if (reading == true) query = query.Where(x => x.Id.StartsWith("read-") && x.Id.Length == 62);
        if (reading == false) query = query.Where(x => !x.Id.StartsWith("read-") || x.Id.Length != 62);
        var sessions = query.OrderByDescending(x => x.IsPinned).OrderByDescending(x => x.SortOrder).OrderByDescending(x => x.UpdatedAt).Take(limit).ToList();
        if (sessions.Count == 0) return Task.FromResult(new List<ChatSessionSummaryDto>());
        var ids = sessions.Select(x => x.Id).ToList();
        var activity = _db.Queryable<AiChatMessage>().Where(x => ids.Contains(x.SessionId)).GroupBy(x => x.SessionId)
            .Select(x => new
            {
                x.SessionId,
                Count = SqlFunc.AggregateCount(x.Id),
                LatestId = SqlFunc.AggregateMax(x.Id),
                LatestAssistantId = SqlFunc.AggregateMax(SqlFunc.IIF(x.Role.ToLower() == "assistant", x.Id, 0L))
            }).ToList().ToDictionary(x => x.SessionId);
        var latestIds = activity.Values.Select(x => x.LatestId).ToList();
        var assistantIds = activity.Values.Select(x => x.LatestAssistantId).Where(id => id > 0).ToList();
        var latestText = latestIds.Count == 0 ? new Dictionary<long, string>() : _db.Queryable<AiChatMessage>()
            .Where(x => latestIds.Contains(x.Id)).Select(x => new { x.Id, x.Content }).ToList().ToDictionary(x => x.Id, x => x.Content);
        var assistantMeta = assistantIds.Count == 0 ? new Dictionary<long, string?>() : _db.Queryable<AiChatMessage>()
            .Where(x => assistantIds.Contains(x.Id)).Select(x => new { x.Id, x.MetadataJson }).ToList().ToDictionary(x => x.Id, x => x.MetadataJson);
        var projectIds = sessions.Where(x => x.CodeProjectId.HasValue).Select(x => x.CodeProjectId!.Value).Distinct().ToList();
        var projects = projectIds.Count == 0 ? new Dictionary<long, AiCodeProject>() : _db.Queryable<AiCodeProject>().Where(x => projectIds.Contains(x.Id) && !x.IsDeleted).ToList().ToDictionary(x => x.Id);
        return Task.FromResult(sessions.Select(session =>
        {
            var row = activity.GetValueOrDefault(session.Id);
            return ToSummary(session, row?.Count ?? 0, latestText.GetValueOrDefault(row?.LatestId ?? 0),
                assistantMeta.GetValueOrDefault(row?.LatestAssistantId ?? 0), projects.GetValueOrDefault(session.CodeProjectId ?? 0));
        }).ToList());
    }

    public async Task<List<ChatQuestionDto>?> QuestionsAsync(AuthenticatedUser user, string sessionId, long beforeMessageId, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!await _db.Queryable<AiChatSession>().AnyAsync(x => x.Id == sessionId && x.UserId == user.Id && !x.IsDeleted)) return null;
        // Project only the rail labels, never the assistant text, metadata or reasoning.
        return await _db.Queryable<AiChatMessage>().Where(x => x.SessionId == sessionId && x.Role == "user" && x.Id < beforeMessageId)
            .OrderBy(x => x.Id).Select(x => new ChatQuestionDto { Id = x.Id, Preview = SqlFunc.Substring(x.Content, 0, 120) })
            .ToListAsync(cancellationToken);
    }

    public async Task<ChatSessionDetailDto?> GetAsync(AuthenticatedUser user, string sessionId, CancellationToken cancellationToken, long? afterMessageId = null,
        int? limit = null, long? beforeMessageId = null, long? fromMessageId = null)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var session = await _db.Queryable<AiChatSession>().FirstAsync(x => x.Id == sessionId && x.UserId == user.Id && !x.IsDeleted);
        if (session == null) return null;
        var history = _db.Queryable<AiChatMessage>().Where(x => x.SessionId == session.Id);
        var after = afterMessageId.GetValueOrDefault();
        long? previous = null;
        List<AiChatMessage> messages;
        var paged = limit.HasValue || beforeMessageId.HasValue || fromMessageId.HasValue;
        if (paged)
        {
            var size = Math.Clamp(limit ?? 50, 1, 50);
            if (fromMessageId is long from)
            {
                messages = await history.Clone().Where(x => x.Id >= from).OrderBy(x => x.Id).Take(size).ToListAsync(cancellationToken);
                var predecessor = await history.Clone().Where(x => x.Id < from).OrderByDescending(x => x.Id)
                    .Select(x => x.Id).FirstAsync();
                if (predecessor > 0) previous = predecessor;
            }
            else
            {
                var before = beforeMessageId.GetValueOrDefault();
                messages = await history.Clone().WhereIF(before > 0, x => x.Id < before)
                    .OrderByDescending(x => x.Id).Take(size + 1).ToListAsync(cancellationToken);
                if (messages.Count > size)
                {
                    previous = messages[^1].Id;
                    messages.RemoveAt(size);
                }
                messages.Reverse();
            }
        }
        else
        {
            // Keep full exports, existing clients and the incremental delivery protocol intact.
            messages = await history.Clone().WhereIF(after > 0, x => x.Id > after).OrderBy(x => x.Id).ToListAsync(cancellationToken);
        }
        var dto = new ChatSessionDetailDto
        {
            Id = session.Id,
            Title = session.Title,
            CreatedAt = session.CreatedAt,
            UpdatedAt = session.UpdatedAt,
            MessageCount = after > 0 || paged ? await history.CountAsync() : messages.Count,
            PreviousMessageId = previous,
            LastMessage = after > 0 ? string.Empty : messages.LastOrDefault()?.Content ?? string.Empty,
            MessagesAfterId = after > 0 ? after : null,
            ProjectId = session.CodeProjectId,
            ProjectName = session.CodeProjectId.HasValue ? _db.Queryable<AiCodeProject>().Where(x => x.Id == session.CodeProjectId.Value && !x.IsDeleted).Select(x => x.DisplayName).First() : null,
            SortOrder = session.SortOrder ?? 0,
            Priority = session.Priority ?? "normal",
            IsPinned = session.IsPinned ?? false,
            Preferences = DeserializeObject(session.PreferencesJson),
            Messages = messages.Select(x => new ChatSessionMessageDto { Id = x.Id, Role = x.Role, Content = x.Content, Thinking = x.Thinking, Citations = DeserializeValue(x.CitationsJson), Metadata = DeserializeValue(x.MetadataJson), CreatedAt = x.CreatedAt }).ToList()
        };
        return dto;
    }

    public Task<bool> RenameAsync(AuthenticatedUser user, string sessionId, string title, CancellationToken cancellationToken)
    {
        title = title.Trim();
        if (title.Length == 0) return Task.FromResult(false);
        var normalizedTitle = title[..Math.Min(title.Length, 160)];
        var updatedAt = DateTime.UtcNow;
        var count = _db.Updateable<AiChatSession>()
            .SetColumns(x => x.Title == normalizedTitle)
            .SetColumns(x => x.UpdatedAt == updatedAt)
            .Where(x => x.Id == sessionId && x.UserId == user.Id && !x.IsDeleted)
            .ExecuteCommand();
        return Task.FromResult(count > 0);
    }

    public Task<bool> DeleteAsync(AuthenticatedUser user, string sessionId, CancellationToken cancellationToken)
    {
        var count = _db.Updateable<AiChatSession>().SetColumns(x => x.IsDeleted == true).Where(x => x.Id == sessionId && x.UserId == user.Id && !x.IsDeleted).ExecuteCommand();
        return Task.FromResult(count > 0);
    }

    public Task<bool> ArchiveAsync(AuthenticatedUser user, string sessionId, CancellationToken cancellationToken)
    {
        var count = _db.Updateable<AiChatSession>()
            .SetColumns(x => x.IsArchived == true)
            .SetColumns(x => x.IsPinned == false)
            .SetColumns(x => x.UpdatedAt == DateTime.UtcNow)
            .Where(x => x.Id == sessionId && x.UserId == user.Id && !x.IsDeleted && !x.IsArchived)
            .ExecuteCommand();
        return Task.FromResult(count > 0);
    }

    public Task<bool> ReorderAsync(AuthenticatedUser user, IReadOnlyList<string> sessionIds, CancellationToken cancellationToken)
    {
        var normalized = sessionIds.Where(id => !string.IsNullOrWhiteSpace(id)).Select(id => id.Trim()).Distinct(StringComparer.Ordinal).Take(100).ToList();
        if (normalized.Count == 0) return Task.FromResult(false);
        var owned = _db.Queryable<AiChatSession>().Where(x => x.UserId == user.Id && normalized.Contains(x.Id) && !x.IsDeleted).ToList();
        if (owned.Count != normalized.Count) return Task.FromResult(false);
        var lookup = owned.ToDictionary(x => x.Id, StringComparer.Ordinal);
        for (var index = 0; index < normalized.Count; index++)
        {
            var session = lookup[normalized[index]];
            session.SortOrder = normalized.Count - index;
            _db.Updateable(session).UpdateColumns(x => x.SortOrder).ExecuteCommand();
        }
        return Task.FromResult(true);
    }

    public Task<bool> UpdateMetadataAsync(AuthenticatedUser user, string sessionId, UpdateChatSessionMetaRequest request, CancellationToken cancellationToken)
    {
        var session = _db.Queryable<AiChatSession>().First(x => x.Id == sessionId && x.UserId == user.Id && !x.IsDeleted);
        if (session == null) return Task.FromResult(false);

        if (request.Priority != null)
        {
            var priority = request.Priority.Trim().ToLowerInvariant();
            if (priority is not ("high" or "normal" or "low")) return Task.FromResult(false);
            session.Priority = priority;
        }
        if (request.IsPinned.HasValue) session.IsPinned = request.IsPinned.Value;

        session.UpdatedAt = DateTime.UtcNow;
        _db.Updateable(session).UpdateColumns(x => new { x.Priority, x.IsPinned, x.UpdatedAt }).ExecuteCommand();
        return Task.FromResult(true);
    }

    public Task<List<ChatProjectPreferenceDto>> ListProjectPreferencesAsync(AuthenticatedUser user, CancellationToken cancellationToken)
    {
        var preferences = _db.Queryable<AiChatProjectPreference>().Where(x => x.UserId == user.Id).ToList();
        return Task.FromResult(preferences.Select(x => new ChatProjectPreferenceDto { ProjectId = x.CodeProjectId, IsPinned = x.IsPinned, IsArchived = x.IsArchived, SortMode = x.SortMode }).ToList());
    }

    public Task<bool> UpdateProjectPreferenceAsync(AuthenticatedUser user, long projectId, UpdateChatProjectPreferenceRequest request, CancellationToken cancellationToken)
    {
        if (!_projectAccess.CanAccess(user, projectId)) return Task.FromResult(false);
        var preference = _db.Queryable<AiChatProjectPreference>().First(x => x.UserId == user.Id && x.CodeProjectId == projectId);
        var isNew = preference == null;
        if (preference == null)
        {
            preference = new AiChatProjectPreference { UserId = user.Id, CodeProjectId = projectId };
        }
        if (request.IsPinned.HasValue) preference.IsPinned = request.IsPinned.Value;
        if (request.IsArchived.HasValue) preference.IsArchived = request.IsArchived.Value;
        if (request.SortMode != null)
        {
            var sortMode = request.SortMode.Trim().ToLowerInvariant();
            if (sortMode is not ("updated" or "priority" or "manual")) return Task.FromResult(false);
            preference.SortMode = sortMode;
        }
        preference.UpdatedAt = DateTime.UtcNow;
        if (isNew) _db.Insertable(preference).ExecuteCommand();
        else _db.Updateable(preference).UpdateColumns(x => new { x.IsPinned, x.IsArchived, x.SortMode, x.UpdatedAt }).ExecuteCommand();
        return Task.FromResult(true);
    }

    public Task<ChatSidebarPreferenceDto> GetSidebarPreferenceAsync(AuthenticatedUser user, CancellationToken cancellationToken)
    {
        var preference = _db.Queryable<AiChatSidebarPreference>().First(x => x.UserId == user.Id);
        return Task.FromResult(new ChatSidebarPreferenceDto { ProjectSortMode = preference?.ProjectSortMode is "name" ? "name" : "recent" });
    }

    public Task<bool> UpdateSidebarPreferenceAsync(AuthenticatedUser user, UpdateChatSidebarPreferenceRequest request, CancellationToken cancellationToken)
    {
        var mode = request.ProjectSortMode?.Trim().ToLowerInvariant();
        if (mode is not ("name" or "recent")) return Task.FromResult(false);
        var preference = _db.Queryable<AiChatSidebarPreference>().First(x => x.UserId == user.Id);
        if (preference == null)
        {
            _db.Insertable(new AiChatSidebarPreference { UserId = user.Id, ProjectSortMode = mode, UpdatedAt = DateTime.UtcNow }).ExecuteCommand();
        }
        else
        {
            preference.ProjectSortMode = mode;
            preference.UpdatedAt = DateTime.UtcNow;
            _db.Updateable(preference).UpdateColumns(x => new { x.ProjectSortMode, x.UpdatedAt }).ExecuteCommand();
        }
        return Task.FromResult(true);
    }

    private AiChatSession EnsureSession(AuthenticatedUser user, ChatCompleteRequest request)
    {
        var sessionId = request.SessionId?.Trim();
        if (string.IsNullOrWhiteSpace(sessionId) || sessionId.Length > 64) sessionId = Guid.NewGuid().ToString("N");
        request.SessionId = sessionId;
        var session = _db.Queryable<AiChatSession>().First(x => x.Id == sessionId && !x.IsDeleted);
        if (session != null && session.UserId == user.Id && !session.IsArchived)
        {
            if (Reading.ReadingSession.IsReading(sessionId) && session.CodeProjectId != request.CodeProjectId)
                throw new InvalidOperationException("切换项目须新建阅读会话。");
            session.CodeProjectId = ResolveProjectId(user, request.CodeProjectId);
            ValidateRepositoryScope(user, session.CodeProjectId, request.CodeRepositoryNames);
            session.PreferencesJson = SerializePreferences(request, session.PreferencesJson);
            return session;
        }
        if (session != null) {
            sessionId = Guid.NewGuid().ToString("N");
            request.SessionId = sessionId;
        }
        var projectId = ResolveProjectId(user, request.CodeProjectId);
        ValidateRepositoryScope(user, projectId, request.CodeRepositoryNames);
        session = new AiChatSession { Id = sessionId, UserId = user.Id, Title = MakeTitle(request.Message), CodeProjectId = projectId, SortOrder = NextSortOrder(user.Id), PreferencesJson = SerializePreferences(request) };
        _db.Insertable(session).ExecuteCommand();
        return session;
    }

    private long? ResolveProjectId(AuthenticatedUser user, long? projectId)
    {
        if (!projectId.HasValue) return null;
        if (!_projectAccess.CanAccess(user, projectId.Value)) throw new InvalidOperationException("The selected code project is unavailable for this account.");
        return projectId;
    }

    private void ValidateRepositoryScope(AuthenticatedUser user, long? projectId, IReadOnlyCollection<string> repositoryNames)
    {
        var requested = repositoryNames.Where(name => !string.IsNullOrWhiteSpace(name)).Select(name => name.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (requested.Count == 0) return;
        if (!projectId.HasValue)
        {
            if (!user.IsAdministrator) throw new InvalidOperationException("A project must be selected before using a code repository.");
            return;
        }
        var allowed = _db.Queryable<AiCodeRepository>().Where(item => item.ProjectId == projectId.Value && !item.IsDeleted).Select(item => item.Name).ToList();
        if (requested.Any(name => !allowed.Contains(name, StringComparer.OrdinalIgnoreCase)))
            throw new InvalidOperationException("A selected code repository is outside the current project.");
    }

    private int NextSortOrder(string userId) => (_db.Queryable<AiChatSession>().Where(x => x.UserId == userId && !x.IsDeleted).Max(x => x.SortOrder) ?? 0) + 1;
    private static string SerializePreferences(ChatCompleteRequest request, string? existing = null)
    {
        var preferences = DeserializeObject(existing);
        preferences["knowledge_base_names"] = request.KnowledgeBaseNames;
        preferences["knowledge_scope_uri"] = request.KnowledgeScopeUri;
        preferences["knowledge_scope_uris"] = request.KnowledgeScopeUris;
        preferences["code_project_id"] = request.CodeProjectId;
        preferences["code_repository_names"] = request.CodeRepositoryNames;
        preferences["model_id"] = request.ModelId;
        preferences["codex_model_id"] = request.CodexModelId;
        preferences["mode"] = request.Mode;
        preferences["agent"] = request.Agent;
        return JsonSerializer.Serialize(preferences);
    }
    internal static ChatSessionSummaryDto ToSummary(AiChatSession session, List<AiChatMessage> messages, AiCodeProject? project)
        => ToSummary(session, messages.Count, messages.FirstOrDefault()?.Content,
            messages.FirstOrDefault(item => string.Equals(item.Role, "assistant", StringComparison.OrdinalIgnoreCase))?.MetadataJson, project);

    private static ChatSessionSummaryDto ToSummary(AiChatSession session, int messageCount, string? latestContent, string? assistantMetadata, AiCodeProject? project)
    {
        var preferences = DeserializeObject(session.PreferencesJson);
        var metadata = DeserializeObject(assistantMetadata);
        return new ChatSessionSummaryDto
        {
            Id = session.Id,
            Title = session.Title,
            CreatedAt = session.CreatedAt,
            UpdatedAt = session.UpdatedAt,
            MessageCount = messageCount,
            LastMessage = latestContent ?? string.Empty,
            ProjectId = session.CodeProjectId,
            ProjectName = project?.DisplayName,
            SortOrder = session.SortOrder ?? 0,
            Priority = session.Priority ?? "normal",
            IsPinned = session.IsPinned ?? false,
            Agent = JsonString(preferences, "agent"),
            ModelId = JsonString(metadata, "model_id") ?? JsonString(preferences, "model_id") ?? JsonString(preferences, "codex_model_id"),
            Model = JsonString(metadata, "model"),
        };
    }
    private static string MakeTitle(string message) => string.IsNullOrWhiteSpace(message) ? "新会话" : message.Trim().Replace('\r', ' ').Replace('\n', ' ')[..Math.Min(message.Trim().Replace('\r', ' ').Replace('\n', ' ').Length, 40)];
    private static Dictionary<string, object?> DeserializeObject(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return [];
        try { return JsonSerializer.Deserialize<Dictionary<string, object?>>(value) ?? []; }
        catch (JsonException) { return []; }
    }
    private static string? JsonString(Dictionary<string, object?> value, string key)
    {
        if (!value.TryGetValue(key, out var raw)) return null;
        if (raw is JsonElement element && element.ValueKind == JsonValueKind.String) return element.GetString();
        return raw as string;
    }
    private static object? DeserializeValue(string? value) => string.IsNullOrWhiteSpace(value) ? null : JsonSerializer.Deserialize<object>(value);
}
