using AiAgent.Backend.Dtos.Feedback;
using AiAgent.Backend.Services.Auth;
using Furion.DynamicApiController;
using Microsoft.AspNetCore.Mvc;

namespace AiAgent.Backend.Services.Feedback;

[DynamicApiController]
[ApiDescriptionSettings("v1", KeepName = true)]
[Route("api/v1/feedback")]
public sealed class FeedbackAppService(IHttpContextAccessor accessor, IAuthService auth, FeedbackStore store) : IDynamicApiController
{
    [HttpGet("/api/v1/feedback")]
    public async Task<ActionResult<FeedbackPage>> List([FromQuery] string? status, [FromQuery] bool mine, [FromQuery] int offset, CancellationToken token)
    {
        var user = await CurrentUser(token);
        if (user is null) return new UnauthorizedResult();
        try { return await store.ListAsync(user, status, mine, offset, token); }
        catch (FeedbackValidationException error) { return Invalid(error); }
    }

    [HttpPost("/api/v1/feedback")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(27 * 1024 * 1024)]
    [RequestFormLimits(MultipartBodyLengthLimit = 27 * 1024 * 1024)]
    public async Task<ActionResult<FeedbackDetail>> Create([FromForm] CreateFeedbackForm form, CancellationToken token)
    {
        var user = await CurrentUser(token);
        if (user is null) return new UnauthorizedResult();
        try { return await store.CreateAsync(user, form, token); }
        catch (FeedbackValidationException error) { return Invalid(error); }
    }

    [HttpGet("{id:guid}")]
    public async Task<ActionResult<FeedbackDetail>> Detail([FromRoute] Guid id, CancellationToken token)
    {
        var user = await CurrentUser(token);
        if (user is null) return new UnauthorizedResult();
        var detail = await store.GetAsync(user, id, token);
        return detail is null ? new NotFoundResult() : new ActionResult<FeedbackDetail>(detail);
    }

    [HttpPut("{id:guid}/status")]
    public async Task<ActionResult<FeedbackDetail>> Update([FromRoute] Guid id, [FromBody] UpdateFeedbackRequest request, CancellationToken token)
    {
        var user = await CurrentUser(token);
        if (user is null) return new UnauthorizedResult();
        try
        {
            var detail = await store.UpdateAsync(user, id, request, token);
            return detail is null ? new NotFoundResult() : new ActionResult<FeedbackDetail>(detail);
        }
        catch (UnauthorizedAccessException) when (!store.CanManage(user)) { return new StatusCodeResult(StatusCodes.Status403Forbidden); }
        catch (FeedbackValidationException error) { return Invalid(error); }
        catch (FeedbackConflictException) { return new ConflictObjectResult(new { message = "工单已更新，请重新打开后再保存。" }); }
    }

    [HttpGet("{id:guid}/attachments/{attachmentId:guid}")]
    public async Task<IActionResult> Attachment([FromRoute] Guid id, [FromRoute] Guid attachmentId, [FromQuery] bool preview, CancellationToken token)
    {
        var user = await CurrentUser(token);
        if (user is null) return new UnauthorizedResult();
        var content = await store.OpenAttachmentAsync(user, id, attachmentId, token);
        if (content is null) return new NotFoundResult();
        var (stream, attachment) = content.Value;
        accessor.HttpContext!.Response.Headers["X-Content-Type-Options"] = "nosniff";
        return preview && attachment.ContentType.StartsWith("image/", StringComparison.Ordinal)
            ? new FileStreamResult(stream, attachment.ContentType)
            : new FileStreamResult(stream, "application/octet-stream") { FileDownloadName = attachment.Name };
    }

    private Task<AuthenticatedUser?> CurrentUser(CancellationToken token)
    {
        var context = accessor.HttpContext!;
        context.Response.Headers.CacheControl = "private, no-store";
        return auth.TryGetCurrentUserAsync(context, token);
    }

    private static BadRequestObjectResult Invalid(FeedbackValidationException error) => new(new { message = error.Message });
}
