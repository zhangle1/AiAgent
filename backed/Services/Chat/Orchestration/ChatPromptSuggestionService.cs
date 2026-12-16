using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using Microsoft.Extensions.Caching.Memory;
using SqlSugar;

namespace AiAgent.Backend.Services.Chat.Orchestration;

internal sealed class ChatPromptSuggestionService(ISqlSugarClient database,
    ILogger<ChatPromptSuggestionService> logger) : IDisposable
{
    private readonly MemoryCache _pending = new(new MemoryCacheOptions { SizeLimit = 512 });
    private readonly SemaphoreSlim _capacity = new(4);
    private sealed record Pending(string CommandId, long? ProjectId, long[] ReferencedProjects, bool ProjectOpener,
        Func<CancellationToken, Task<string?>> Sample)
    {
        internal int Started;
    }

    internal bool Remember(ChatCompleteRequest request, AuthenticatedUser user, long messageId)
    {
        if (!request.PromptSuggestions || request.Goal != null || request.RecoverOnly ||
            request.SamplePrompt is not { } sample || string.IsNullOrEmpty(request.CommandId) ||
            string.IsNullOrEmpty(request.SessionId)) return false;

        var entry = new Pending(request.CommandId, request.CodeProjectId, request.ProjectReferences.Select(value => value.ProjectId).Distinct().ToArray(),
            request.CodeProjectId != null && IsOpener(request.Message), sample);
        _pending.Set((user.Id, request.SessionId, messageId), entry, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(3) });
        return true;
    }

    internal async Task<ChatPromptSuggestionResponse> SuggestAsync(AuthenticatedUser user, string sessionId, long messageId, CancellationToken cancellationToken)
    {
        ChatPromptSuggestionResponse empty = new(null, "unavailable");
        if (!_pending.TryGetValue<Pending>((user.Id, sessionId, messageId), out var pending) || pending == null || !await _capacity.WaitAsync(0, cancellationToken))
            return empty;

        try
        {
            if (Interlocked.Exchange(ref pending.Started, 1) != 0 || !IsCurrent(user, sessionId, messageId, pending)) return empty;
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(30));
            var sampled = (await pending.Sample(deadline.Token))?.Trim();
            // Null also covers a stale source turn or a busy worker. Never substitute a suggestion in those cases.
            if (sampled == null || deadline.IsCancellationRequested || !IsCurrent(user, sessionId, messageId, pending)) return empty;
            if (sampled.Length == 0 || sampled.Equals("NO_PREDICTION", StringComparison.OrdinalIgnoreCase))
                return pending.ProjectOpener
                    ? new("帮我梳理一下当前项目的主要模块和启动入口。", "project_starter")
                    : new(null, "none");
            return Normalize(sampled) is { } suggestion ? new(suggestion, "codex") : new(null, "none");
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception error)
        {
            logger.LogDebug("Prompt suggestion unavailable ({ExceptionType}).", error.GetType().Name);
            return empty;
        }
        finally { _capacity.Release(); }
    }

    private bool IsCurrent(AuthenticatedUser user, string sessionId, long messageId, Pending pending)
    {
        using var db = database.CopyNew();
        var session = db.Queryable<AiChatSession>().First(row => row.Id == sessionId && row.UserId == user.Id && !row.IsDeleted && !row.IsArchived);
        if (session == null || session.CodeProjectId != pending.ProjectId) return false;
        var access = new ProjectAccessService(db);
        if ((pending.ProjectId is long projectId && !access.CanAccess(user, projectId)) ||
            pending.ReferencedProjects.Any(id => !access.CanAccess(user, id))) return false;

        var latest = db.Queryable<AiChatMessage>().Where(row => row.SessionId == sessionId).OrderByDescending(row => row.Id)
            .Select(row => new { row.Id, row.Role }).First();
        return latest?.Id == messageId && latest.Role == "assistant" && !db.Queryable<AiChatDelivery>().Any(row =>
            row.UserId == user.Id && row.SessionId == sessionId && row.CommandId != pending.CommandId &&
            (row.Status == "queued" || row.Status == "running" || row.Status == "steering"));
    }

    private static bool IsOpener(string message) =>
        message.Trim().TrimEnd('!', '！', '。', '.', '?', '？').ToLowerInvariant() is
            "test" or "ping" or "hello" or "hi" or "你好" or "在吗" or "测试" or "测试一下" or "连接测试";

    private static string? Normalize(string text)
    {
        if (text.Length > 160 || text.Any(char.IsControl) || text.StartsWith('/') || text.Contains("```", StringComparison.Ordinal)) return null;
        return text;
    }

    public void Dispose()
    {
        _pending.Dispose();
        _capacity.Dispose();
    }
}
