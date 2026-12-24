using AiAgent.Backend.Dtos.Reading;
using AiAgent.Backend.Services.Auth;
using Furion.DynamicApiController;
using Microsoft.AspNetCore.Mvc;

namespace AiAgent.Backend.Services.Reading;

[DynamicApiController]
[ApiDescriptionSettings("v1", KeepName = true)]
[Route("api/v1/reading/books")]
public sealed class ReadingAppService(IHttpContextAccessor accessor, IAuthService auth, ReadingStore store) : IDynamicApiController
{
    private async Task<AuthenticatedUser?> Staff(CancellationToken token)
    {
        var context = accessor.HttpContext!;
        context.Response.Headers.CacheControl = "private, no-store";
        var user = await auth.TryGetCurrentUserAsync(context, token);
        return user is { IsCustomer: false } ? user : null;
    }

    [HttpGet("/api/v1/reading/books")]
    public async Task<ActionResult<List<ReadingBook>>> List(CancellationToken token)
    {
        if (await Staff(token) is not { } user) return new UnauthorizedResult();
        return await store.ListAsync(user, token);
    }

    [HttpGet("{id:guid}")]
    public async Task<ActionResult<ReadingBook>> Detail([FromRoute] Guid id, CancellationToken token)
    {
        if (await Staff(token) is not { } user) return new UnauthorizedResult();
        var book = await store.GetAsync(user, id, token);
        return book == null ? new NotFoundResult() : new ActionResult<ReadingBook>(book);
    }

    [HttpPost("/api/v1/reading/books")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(ReadingStore.MaxBytes + 1024 * 1024)]
    [RequestFormLimits(MultipartBodyLengthLimit = ReadingStore.MaxBytes)]
    public async Task<ActionResult<ReadingBook>> Import([FromForm] ImportBookForm form, CancellationToken token)
    {
        if (await Staff(token) is not { } user) return new UnauthorizedResult();
        try { return await store.ImportAsync(user, form, token); }
        catch (ArgumentException ex) { return new BadRequestObjectResult(new { message = ex.Message }); }
    }

    [HttpGet("{id:guid}/pdf")]
    public async Task<IActionResult> Pdf([FromRoute] Guid id, CancellationToken token)
    {
        if (await Staff(token) is not { } user) return new UnauthorizedResult();
        var stream = store.Open(user, id);
        if (stream == null) return new NotFoundResult();
        accessor.HttpContext!.Response.Headers["X-Content-Type-Options"] = "nosniff";
        return new FileStreamResult(stream, "application/pdf") { EnableRangeProcessing = true };
    }

    [HttpPut("{id:guid}/progress")]
    public async Task<ActionResult<ReadingProgress>> Progress([FromRoute] Guid id, [FromBody] SaveReadingPosition request, CancellationToken token)
    {
        if (await Staff(token) is not { } user) return new UnauthorizedResult();
        try
        {
            var progress = await store.SaveAsync(user, id, request, token);
            return progress == null ? new NotFoundResult() : new ActionResult<ReadingProgress>(progress);
        }
        catch (ArgumentException ex) { return new BadRequestObjectResult(new { message = ex.Message }); }
        catch (ReadingConflictException) { return new ConflictObjectResult(new { message = "其他窗口已更新进度，请刷新后继续。" }); }
    }
}
