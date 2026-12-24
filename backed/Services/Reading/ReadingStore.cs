using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AiAgent.Backend.Dtos.Reading;
using AiAgent.Backend.Services.Auth;
using UglyToad.PdfPig;

namespace AiAgent.Backend.Services.Reading;

public sealed class ReadingConflictException : Exception;

public sealed class ReadingStore(IConfiguration configuration)
{
    private readonly string _root = Path.GetFullPath(Path.Combine(configuration["DataPath"] ?? "data", "reading"));
    private readonly SemaphoreSlim _writes = new(1);
    public const int MaxMegabytes = 300;
    public const int MaxBytes = MaxMegabytes * 1024 * 1024;

    private string DirectoryFor(Guid id) => Path.Combine(_root, id.ToString("N"));
    private string ProgressFor(Guid id, AuthenticatedUser user) =>
        Path.Combine(DirectoryFor(id), Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(user.Id))) + ".json");

    private static void RequireStaff(AuthenticatedUser user)
    {
        if (user.IsCustomer) throw new UnauthorizedAccessException();
    }

    public async Task<List<ReadingBook>> ListAsync(AuthenticatedUser user, CancellationToken token)
    {
        RequireStaff(user);
        var books = new List<ReadingBook>();
        if (!Directory.Exists(_root)) return books;
        foreach (var directory in Directory.EnumerateDirectories(_root))
        {
            token.ThrowIfCancellationRequested();
            if (!Guid.TryParseExact(Path.GetFileName(directory), "N", out var id)) continue;
            if (await GetAsync(user, id, token) is { } book) books.Add(book);
        }
        return books.OrderByDescending(item => item.CreatedAt).ToList();
    }

    public async Task<ReadingBook?> GetAsync(AuthenticatedUser user, Guid id, CancellationToken token)
    {
        RequireStaff(user);
        var book = await ReadAsync<ReadingBook>(Path.Combine(DirectoryFor(id), "book.json"), token);
        return book == null ? null : book with { Progress = await ReadAsync<ReadingProgress>(ProgressFor(id, user), token) };
    }

    public FileStream? Open(AuthenticatedUser user, Guid id)
    {
        RequireStaff(user);
        var path = Path.Combine(DirectoryFor(id), "book.pdf");
        return File.Exists(path) ? File.OpenRead(path) : null;
    }

    public async Task<ReadingBook> ImportAsync(AuthenticatedUser user, ImportBookForm form, CancellationToken token)
    {
        RequireStaff(user);
        var title = form.Title?.Trim() ?? "";
        var category = form.Category?.Trim() ?? "";
        var description = form.Description?.Trim() ?? "";
        if (title.Length is 0 or > 160 || category.Length is 0 or > 40 || description.Length > 2000)
            throw new ArgumentException("请填写书名和类型，书名限 160 字，类型限 40 字，简介限 2000 字。");
        if (form.File is not { Length: > 0 and <= MaxBytes } file ||
            !string.Equals(Path.GetExtension(file.FileName), ".pdf", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException($"请选择不超过 {MaxMegabytes} MB 的 PDF。");

        var id = Guid.NewGuid();
        var staging = Path.Combine(_root, ".import-" + id.ToString("N"));
        Directory.CreateDirectory(staging);
        var path = Path.Combine(staging, "book.pdf");
        var metadata = Path.Combine(staging, "book.json");
        try
        {
            await using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true))
                await file.CopyToAsync(output, token);
            token.ThrowIfCancellationRequested();
            var pages = PageCount(path);
            var book = new ReadingBook(id.ToString("N"), title, category, description,
                string.IsNullOrWhiteSpace(user.Alias) ? user.Username : user.Alias, pages, DateTimeOffset.UtcNow);
            await File.WriteAllTextAsync(metadata, JsonSerializer.Serialize(book), token);
            token.ThrowIfCancellationRequested();
            Directory.Move(staging, DirectoryFor(id));
            return book;
        }
        finally
        {
            if (Directory.Exists(staging))
            {
                File.Delete(path);
                File.Delete(metadata);
                Directory.Delete(staging);
            }
        }
    }

    private static int PageCount(string path)
    {
        using var input = File.OpenRead(path);
        Span<byte> header = stackalloc byte[5];
        if (input.Read(header) != header.Length || !header.SequenceEqual("%PDF-"u8))
            throw new ArgumentException("文件没有有效的 PDF 文件头。");
        input.Position = 0;
        try
        {
            using var pdf = PdfDocument.Open(input);
            if (!pdf.IsEncrypted && pdf.NumberOfPages > 0) return pdf.NumberOfPages;
        }
        catch (Exception ex) when (ex is not IOException and not OutOfMemoryException)
        {
            throw new ArgumentException("无法读取 PDF，请检查文件是否损坏或已加密。", ex);
        }
        throw new ArgumentException("请导入未加密且包含书页的 PDF。");
    }

    public async Task<ReadingProgress?> SaveAsync(AuthenticatedUser user, Guid id, SaveReadingPosition request, CancellationToken token)
    {
        RequireStaff(user);
        await _writes.WaitAsync(token);
        try
        {
            var book = await GetAsync(user, id, token);
            if (book == null) return null;
            if (request.Page < 1 || request.Page > book.Pages) throw new ArgumentException("页码超出书籍范围。");
            if (request.Revision != (book.Progress?.Revision ?? 0)) throw new ReadingConflictException();
            var next = new ReadingProgress(request.Page, request.Revision + 1, DateTimeOffset.UtcNow);
            var path = ProgressFor(id, user);
            var temp = path + ".tmp";
            try
            {
                await File.WriteAllTextAsync(temp, JsonSerializer.Serialize(next), token);
                File.Move(temp, path, true);
            }
            finally { File.Delete(temp); }
            return next;
        }
        finally { _writes.Release(); }
    }

    private static async Task<T?> ReadAsync<T>(string path, CancellationToken token) where T : class
    {
        if (!File.Exists(path)) return null;
        await using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
        return await JsonSerializer.DeserializeAsync<T>(input, cancellationToken: token);
    }
}
