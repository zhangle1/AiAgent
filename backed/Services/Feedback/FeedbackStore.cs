using System.Text;
using System.Text.Json;
using AiAgent.Backend.Dtos.Feedback;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.Feedback;

public sealed class FeedbackStore(IConfiguration configuration)
{
    private const int PageSize = 30;
    private const int MaxFileSize = 5 * 1024 * 1024;
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);
    private readonly string _root = Path.GetFullPath(Path.Combine(configuration["DataPath"] ?? "data", "feedback"));
    private readonly string _administrator = configuration["Authentication:InitialAdministratorUsername"]?.Trim() is { Length: > 0 } username
        ? username : "superadmin";
    private readonly SemaphoreSlim _write = new(1);

    public async Task<FeedbackPage> ListAsync(AuthenticatedUser user, string? status, bool mine, int offset, CancellationToken token)
    {
        if (status is not null) ValidateStatus(status);
        if (offset < 0) throw new FeedbackValidationException("分页参数无效。");
        var items = new List<FeedbackSummary>();
        if (Directory.Exists(_root))
        {
            foreach (var path in Directory.EnumerateDirectories(_root))
            {
                token.ThrowIfCancellationRequested();
                if (!Guid.TryParseExact(Path.GetFileName(path), "N", out var id)) continue;
                var ticket = await ReadAsync(id, token);
                if (ticket is null || (mine && ticket.OwnerId != user.Id) || (status != null && ticket.Status != status)) continue;
                items.Add(Summarize(ticket, user));
            }
        }
        var page = items.OrderByDescending(item => item.CreatedAt).ThenByDescending(item => item.Id)
            .Skip(offset).Take(PageSize + 1).ToArray();
        return new FeedbackPage(page.Take(PageSize).ToArray(), page.Length > PageSize);
    }

    public async Task<FeedbackDetail> CreateAsync(AuthenticatedUser user, CreateFeedbackForm form, CancellationToken token)
    {
        var title = Required(form.Title, 120, "标题");
        var description = Required(form.Description, 8000, "问题描述");
        if (form.Category is not ("bug" or "feature" or "other")) throw new FeedbackValidationException("请选择有效的反馈分类。");
        if (form.Files.Count > 5 || form.Files.Any(file => file.Length is <= 0 or > MaxFileSize))
            throw new FeedbackValidationException("最多上传 5 个附件，每个文件须大于 0 且不超过 5 MiB。");

        var id = Guid.NewGuid();
        var staging = Path.Combine(_root, ".create-" + id.ToString("N"));
        Directory.CreateDirectory(staging);
        try
        {
            var attachments = new List<FeedbackAttachment>();
            foreach (var file in form.Files)
                attachments.Add(await SaveAttachmentAsync(staging, file, token));
            var now = DateTimeOffset.UtcNow;
            var ticket = new Ticket(id, user.Id, user.Username, title, form.Category, description, "pending", "", now, now, 1, attachments.ToArray());
            await WriteAsync(Path.Combine(staging, "ticket.json"), ticket, token);
            token.ThrowIfCancellationRequested();
            Directory.Move(staging, TicketDirectory(id));
            return ToDetail(ticket, user);
        }
        finally
        {
            if (Directory.Exists(staging))
            {
                foreach (var path in Directory.EnumerateFiles(staging)) File.Delete(path);
                Directory.Delete(staging);
            }
        }
    }

    public async Task<FeedbackDetail?> GetAsync(AuthenticatedUser user, Guid id, CancellationToken token)
    {
        var ticket = await ReadAsync(id, token);
        return ticket != null && CanView(ticket, user) ? ToDetail(ticket, user) : null;
    }

    public async Task<FeedbackDetail?> UpdateAsync(AuthenticatedUser user, Guid id, UpdateFeedbackRequest request, CancellationToken token)
    {
        if (!CanManage(user)) throw new UnauthorizedAccessException();
        ValidateStatus(request.Status);
        var resolution = request.Resolution?.Trim() ?? "";
        if (resolution.Length > 4000) throw new FeedbackValidationException("处理说明最多 4000 字。");
        await _write.WaitAsync(token);
        try
        {
            var ticket = await ReadAsync(id, token);
            if (ticket is null) return null;
            if (ticket.Version != request.Version) throw new FeedbackConflictException();
            var updated = ticket with { Status = request.Status!, Resolution = resolution, UpdatedAt = DateTimeOffset.UtcNow, Version = ticket.Version + 1 };
            await WriteAsync(Path.Combine(TicketDirectory(id), "ticket.json"), updated, token);
            return ToDetail(updated, user);
        }
        finally { _write.Release(); }
    }

    public async Task<(Stream Stream, FeedbackAttachment Attachment)?> OpenAttachmentAsync(AuthenticatedUser user, Guid id, Guid attachmentId, CancellationToken token)
    {
        var ticket = await ReadAsync(id, token);
        if (ticket is null || !CanView(ticket, user)) return null;
        var attachment = ticket.Attachments.FirstOrDefault(item => item.Id == attachmentId);
        if (attachment is null) return null;
        try { return (File.OpenRead(AttachmentPath(TicketDirectory(id), attachment.Id)), attachment); }
        catch (FileNotFoundException) { return null; }
    }

    public bool CanManage(AuthenticatedUser user) => user.IsAdministrator &&
        string.Equals(user.Username, _administrator, StringComparison.OrdinalIgnoreCase);

    private bool CanView(Ticket ticket, AuthenticatedUser user) => ticket.OwnerId == user.Id || CanManage(user);
    private string TicketDirectory(Guid id) => Path.Combine(_root, id.ToString("N"));
    private static string AttachmentPath(string directory, Guid id) => Path.Combine(directory, id.ToString("N") + ".bin");

    private async Task<Ticket?> ReadAsync(Guid id, CancellationToken token)
    {
        try
        {
            await using var stream = new FileStream(Path.Combine(TicketDirectory(id), "ticket.json"),
                FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, 4096, useAsync: true);
            return await JsonSerializer.DeserializeAsync<Ticket>(stream, cancellationToken: token);
        }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    private static async Task WriteAsync(string path, Ticket ticket, CancellationToken token)
    {
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            await using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, useAsync: true))
                await JsonSerializer.SerializeAsync(stream, ticket, cancellationToken: token);
            token.ThrowIfCancellationRequested();
            File.Move(temporary, path, overwrite: true);
        }
        finally { File.Delete(temporary); }
    }

    private static async Task<FeedbackAttachment> SaveAttachmentAsync(string staging, IFormFile file, CancellationToken token)
    {
        var name = Path.GetFileName(file.FileName.Replace('\\', '/')).Trim();
        if (name.Length is 0 or > 160 || name.Any(char.IsControl)) throw new FeedbackValidationException("附件名称无效。");
        var extension = Path.GetExtension(name).ToLowerInvariant();
        var bytes = new byte[(int)file.Length];
        await using (var source = file.OpenReadStream())
            await source.ReadExactlyAsync(bytes, token);
        var contentType = extension switch
        {
            ".png" when bytes.AsSpan().StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) => "image/png",
            ".jpg" or ".jpeg" when bytes.AsSpan().StartsWith(new byte[] { 255, 216, 255 }) => "image/jpeg",
            ".gif" when bytes.AsSpan().StartsWith("GIF87a"u8) || bytes.AsSpan().StartsWith("GIF89a"u8) => "image/gif",
            ".webp" when bytes.Length >= 12 && bytes.AsSpan().StartsWith("RIFF"u8) && bytes.AsSpan(8).StartsWith("WEBP"u8) => "image/webp",
            ".pdf" when bytes.AsSpan().StartsWith("%PDF-"u8) => "application/pdf",
            ".txt" or ".md" or ".markdown" or ".csv" or ".log" or ".json" when IsText(bytes) => "text/plain",
            _ => throw new FeedbackValidationException("附件格式不支持或内容与扩展名不匹配。文本附件请使用 UTF-8。"),
        };
        var id = Guid.NewGuid();
        await File.WriteAllBytesAsync(AttachmentPath(staging, id), bytes, token);
        return new FeedbackAttachment(id, name, contentType, bytes.Length);
    }

    private static bool IsText(byte[] bytes)
    {
        try { return !StrictUtf8.GetString(bytes).Contains('\0'); }
        catch (DecoderFallbackException) { return false; }
    }

    private FeedbackSummary Summarize(Ticket ticket, AuthenticatedUser user) =>
        new(ticket.Id, ticket.Title, ticket.Category, ticket.Status, ticket.CreatedAt, ticket.OwnerId == user.Id, CanView(ticket, user));

    private FeedbackDetail ToDetail(Ticket ticket, AuthenticatedUser user) =>
        new(Summarize(ticket, user), ticket.Description, ticket.SubmittedBy, ticket.Attachments, ticket.Resolution, ticket.UpdatedAt, ticket.Version, CanManage(user));

    private static string Required(string? value, int limit, string label)
    {
        var trimmed = value?.Trim() ?? "";
        if (trimmed.Length == 0 || trimmed.Length > limit) throw new FeedbackValidationException($"{label}须填写，且最多 {limit} 字。");
        return trimmed;
    }

    private static void ValidateStatus(string? status)
    {
        if (status is not ("pending" or "resolved" or "closed")) throw new FeedbackValidationException("工单状态无效。");
    }

    private sealed record Ticket(Guid Id, string OwnerId, string SubmittedBy, string Title, string Category, string Description,
        string Status, string Resolution, DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt, int Version, FeedbackAttachment[] Attachments);
}

public sealed class FeedbackValidationException(string message) : Exception(message);
public sealed class FeedbackConflictException : Exception;
