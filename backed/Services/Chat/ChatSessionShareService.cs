using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.WebUtilities;
using SqlSugar;

namespace AiAgent.Backend.Services.Chat;

internal sealed class ChatSessionShareService(ISqlSugarClient database, IDataProtectionProvider protection)
{
    private readonly IDataProtector _tokenProtector = protection.CreateProtector("AiAgent.Chat.SessionShare.v1");
    private const int MaxSnapshotLength = 2_000_000;

    internal ChatSessionShareState? GetState(AuthenticatedUser owner, string sessionId, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        using var db = database.CopyNew();
        if (!CanManage(db, owner, sessionId)) return null;
        var share = db.Queryable<AiChatSessionShare>().InSingle(sessionId);
        if (share != null) return new(ToLink(share), [], null);
        var answers = ReadAnswers(db, sessionId);
        return new(null, answers, Revision(answers));
    }

    internal (ChatSessionShareLink? Link, int Status, string? Error) Publish(AuthenticatedUser owner, string sessionId,
        PublishChatSessionShareRequest request, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        using var db = database.CopyNew();
        if (!CanManage(db, owner, sessionId)) return (null, 404, "会话不存在或不可分享。");
        if (db.Queryable<AiChatSessionShare>().Any(share => share.SessionId == sessionId)) return ExistingShareConflict();
        if (request.AnswerIds is not { Length: > 0 } answerIds) return (null, 400, "请至少选择一条回答。");

        var answers = ReadAnswers(db, sessionId);
        if (!string.Equals(request.PreviewRevision, Revision(answers), StringComparison.Ordinal))
            return (null, 409, "会话内容已有更新，请刷新预览后再分享。");
        var selected = answerIds.ToHashSet();
        var snapshot = answers.Where(answer => selected.Contains(answer.Id)).Select(answer => answer.Content).ToArray();
        if (snapshot.Length != selected.Count) return (null, 400, "选择包含无效的回答。");
        var snapshotJson = JsonSerializer.Serialize(snapshot);
        if (snapshotJson.Length > MaxSnapshotLength) return (null, 413, "已选回答内容过长，请减少一些回答后再试。");

        token.ThrowIfCancellationRequested();
        var secret = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var item = new AiChatSessionShare
        {
            SessionId = sessionId, TokenDigest = Digest(secret), ProtectedToken = _tokenProtector.Protect(secret),
            SnapshotJson = snapshotJson, AnswerCount = snapshot.Length, CreatedAt = DateTime.UtcNow
        };
        try { db.Insertable(item).ExecuteCommand(); }
        catch when (db.Queryable<AiChatSessionShare>().Any(share => share.SessionId == sessionId)) { return ExistingShareConflict(); }
        return (new(secret, item.CreatedAt, item.AnswerCount), 200, null);
    }

    internal bool Revoke(AuthenticatedUser owner, string sessionId, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        using var db = database.CopyNew();
        if (!CanManage(db, owner, sessionId)) return false;
        db.Deleteable<AiChatSessionShare>().Where(share => share.SessionId == sessionId).ExecuteCommand();
        return true;
    }

    internal PublicChatSessionShare? ReadPublic(string token, CancellationToken cancellationToken)
    {
        if (token.Length != 43 || token.Any(c => !char.IsAsciiLetterOrDigit(c) && c != '-' && c != '_')) return null;
        cancellationToken.ThrowIfCancellationRequested();
        var digest = Digest(token);
        using var db = database.CopyNew();
        var shared = db.Queryable<AiChatSessionShare, AiChatSession, AiUser>((share, session, owner) =>
                new JoinQueryInfos(JoinType.Inner, share.SessionId == session.Id, JoinType.Inner, session.UserId == owner.Id))
            .Where((share, session, owner) => share.TokenDigest == digest && !session.IsDeleted && !session.IsArchived && !owner.IsDisabled)
            .Select((share, session, owner) => new
            {
                share.CreatedAt, share.SnapshotJson, session.CodeProjectId, OwnerId = owner.Id, owner.Username, owner.Role
            }).First();
        if (shared == null) return null;
        if (shared.CodeProjectId is long projectId &&
            !new ProjectAccessService(db).CanAccess(new(shared.OwnerId, shared.Username, shared.Role), projectId)) return null;
        var answers = JsonSerializer.Deserialize<string[]>(shared.SnapshotJson);
        return answers is { Length: > 0 } ? new(DateTime.SpecifyKind(shared.CreatedAt, DateTimeKind.Utc), answers) : null;
    }

    private ChatSessionShareLink ToLink(AiChatSessionShare share)
    {
        string? secret;
        try { secret = _tokenProtector.Unprotect(share.ProtectedToken); }
        catch (CryptographicException) { secret = null; }
        return new(secret, DateTime.SpecifyKind(share.CreatedAt, DateTimeKind.Utc), share.AnswerCount);
    }

    private static bool CanManage(ISqlSugarClient db, AuthenticatedUser owner, string sessionId)
    {
        if (string.IsNullOrWhiteSpace(sessionId) || sessionId.Length > 64 || Reading.ReadingSession.IsReading(sessionId)) return false;
        var session = db.Queryable<AiChatSession>()
            .First(row => row.Id == sessionId && row.UserId == owner.Id && !row.IsDeleted && !row.IsArchived);
        return session != null && (session.CodeProjectId is not long projectId || new ProjectAccessService(db).CanAccess(owner, projectId));
    }

    private static List<ChatSessionShareAnswer> ReadAnswers(ISqlSugarClient db, string sessionId) =>
        db.Queryable<AiChatMessage>().Where(message => message.SessionId == sessionId && message.Role == "assistant")
            .OrderBy(message => message.Id).Select(message => new { message.Id, message.Content }).ToList()
            .Where(message => !string.IsNullOrWhiteSpace(message.Content))
            .Select(message => new ChatSessionShareAnswer(message.Id, message.Content)).ToList();

    private static string Revision(IReadOnlyList<ChatSessionShareAnswer> answers) => Digest(JsonSerializer.Serialize(answers));
    private static string Digest(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    private static (ChatSessionShareLink?, int, string) ExistingShareConflict() => (null, 409, "这个会话已有分享链接，请刷新后查看。");
}
