using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Services.Auth;
using Furion.DynamicApiController;
using Microsoft.AspNetCore.Mvc;

namespace AiAgent.Backend.Services.Chat;

[DynamicApiController]
[ApiDescriptionSettings("v1", KeepName = true)]
[Route("api/v1/sessions")]
public sealed class ChatSessionShareAppService(IHttpContextAccessor accessor, IAuthService auth) : IDynamicApiController
{
    private const string PublicPath = "/api/v1/session-shares";
    private HttpContext Context => accessor.HttpContext!;
    private ChatSessionShareService Shares => Context.RequestServices.GetRequiredService<ChatSessionShareService>();

    internal static bool IsPublicRead(HttpRequest request) => HttpMethods.IsGet(request.Method) &&
        request.Path.StartsWithSegments(PublicPath, out var remaining) &&
        remaining.Value is { Length: > 1 } suffix && !suffix.AsSpan(1).Contains('/');

    [HttpGet("{sessionId}/share")]
    public Task<ActionResult<ChatSessionShareState>> ReadState([FromRoute] string sessionId, CancellationToken cancellationToken)
    {
        Context.Response.Headers.CacheControl = "no-store";
        return new WebRequestAuthentication(Context, cancellationToken).ReadAsync<ChatSessionShareState>(auth, (owner, token) =>
        {
            var state = Shares.GetState(owner, sessionId, token);
            return Task.FromResult<ActionResult<ChatSessionShareState>>(state is null
                ? new NotFoundObjectResult(new { message = "会话不存在或不可分享。" }) : state);
        });
    }

    [HttpPost("{sessionId}/share")]
    public Task<ActionResult<ChatSessionShareLink>> Publish([FromRoute] string sessionId, [FromBody] PublishChatSessionShareRequest request, CancellationToken cancellationToken)
    {
        Context.Response.Headers.CacheControl = "no-store";
        return new WebRequestAuthentication(Context, cancellationToken).ReadAsync<ChatSessionShareLink>(auth, (owner, token) =>
        {
            var publication = Shares.Publish(owner, sessionId, request, token);
            return Task.FromResult<ActionResult<ChatSessionShareLink>>(publication.Link is { } link ? link
                : new ObjectResult(new { message = publication.Error }) { StatusCode = publication.Status });
        });
    }

    [HttpDelete("{sessionId}/share")]
    public Task<ActionResult<object>> Revoke([FromRoute] string sessionId, CancellationToken cancellationToken)
    {
        Context.Response.Headers.CacheControl = "no-store";
        return new WebRequestAuthentication(Context, cancellationToken).ReadAsync<object>(auth, (owner, token) =>
            Task.FromResult<ActionResult<object>>(Shares.Revoke(owner, sessionId, token)
                ? new OkObjectResult(new { revoked = true }) : new NotFoundObjectResult(new { message = "会话不存在或不可分享。" })));
    }

    [HttpGet(PublicPath + "/{token}")]
    public ActionResult<PublicChatSessionShare> View([FromRoute] string token, CancellationToken cancellationToken)
    {
        Context.Response.Headers.CacheControl = "private, no-store";
        Context.Response.Headers["X-Robots-Tag"] = "noindex, nofollow, noarchive";
        Context.Response.Headers["Referrer-Policy"] = "no-referrer";
        var share = Shares.ReadPublic(token, cancellationToken);
        return share is null ? new NotFoundObjectResult(new { message = "分享链接无效或已撤销。" }) : share;
    }
}
