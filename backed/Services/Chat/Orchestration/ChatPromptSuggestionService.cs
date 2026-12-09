using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using Microsoft.Extensions.Caching.Memory;
using SqlSugar;

namespace AiAgent.Backend.Services.Chat.Orchestration;

internal sealed class ChatPromptSuggestionService(ISqlSugarClient database, IChatPromptSampler sampler,
    ILogger<ChatPromptSuggestionService> logger) : IDisposable
{
    private readonly MemoryCache _pending = new(new MemoryCacheOptions { SizeLimit = 512 });
    private readonly SemaphoreSlim _capacity = new(4);
    private sealed record Pending(string CommandId, long? ProjectId, long[] ReferencedProjects, CodexPromptSuggestionTarget Target)
    {
        internal int Started;
    }

    internal bool Remember(ChatCompleteRequest request, AuthenticatedUser user, long messageId)
    {
        if (!request.PromptSuggestions || request.Goal != null || request.RecoverOnly ||
            request.PromptSuggestionTarget is not { } target || string.IsNullOrEmpty(request.CommandId) ||
            string.IsNullOrEmpty(request.SessionId)) return false;

        var entry = new Pending(request.CommandId, request.CodeProjectId, request.ProjectReferences.Select(value => value.ProjectId).Distinct().ToArray(), target);
        _pending.Set((user.Id, request.SessionId, messageId), entry, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(3) });
        return true;
    }

    internal async Task<ChatPromptSuggestionResponse> SuggestAsync(AuthenticatedUser user, string sessionId, long messageId, CancellationToken cancellationToken)
    {
        ChatPromptSuggestionResponse empty = new(null);
        if (!_pending.TryGetValue<Pending>((user.Id, sessionId, messageId), out var pending) || pending == null || !await _capacity.WaitAsync(0, cancellationToken))
            return empty;

        try
        {
            if (Interlocked.Exchange(ref pending.Started, 1) != 0 || !IsCurrent(user, sessionId, messageId, pending)) return empty;
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(15));
            var suggestion = Normalize(await sampler.SamplePromptAsync(pending.Target, deadline.Token));
            if (suggestion == null || deadline.IsCancellationRequested || !IsCurrent(user, sessionId, messageId, pending)) return empty;
            return new(suggestion);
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

    private static string? Normalize(string? value)
    {
        var text = value?.Trim();
        if (string.IsNullOrEmpty(text) || text.Length > 160 || string.Equals(text, "NO_PREDICTION", StringComparison.OrdinalIgnoreCase) ||
            text.Any(char.IsControl) || text.StartsWith('/') || text.Contains('`')) return null;
        return text;
    }

    public void Dispose()
    {
        _pending.Dispose();
        _capacity.Dispose();
    }
}
