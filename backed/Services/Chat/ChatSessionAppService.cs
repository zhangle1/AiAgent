using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Services.Auth;
using Furion.DynamicApiController;
using Microsoft.AspNetCore.Mvc;

namespace AiAgent.Backend.Services.Chat;

[DynamicApiController]
[ApiDescriptionSettings("v1", KeepName = true)]
[Route("api/v1/sessions")]
public sealed class ChatSessionAppService : IDynamicApiController
{
    private readonly IHttpContextAccessor _httpContextAccessor;
    private readonly IAuthService _authService;
    private readonly IChatSessionService _sessions;
    private readonly IChatDebugTraceStore _debugTraceStore;
    public ChatSessionAppService(IHttpContextAccessor httpContextAccessor, IAuthService authService, IChatSessionService sessions, IChatDebugTraceStore debugTraceStore) => (_httpContextAccessor, _authService, _sessions, _debugTraceStore) = (httpContextAccessor, authService, sessions, debugTraceStore);

    [HttpGet("list")]
    public Task<ActionResult<object>> List([FromQuery] int limit = 50, CancellationToken cancellationToken = default, [FromQuery] bool? reading = null)
        => new WebRequestAuthentication(_httpContextAccessor.HttpContext!, cancellationToken)
            .ReadAsync<object>(_authService, async (user, token) =>
                new OkObjectResult(new { sessions = await _sessions.ListAsync(user, Math.Clamp(limit, 1, 100), token, reading) }));

    [HttpPost("create")]
    public async Task<IActionResult> Create([FromBody] CreateChatSessionRequest request, CancellationToken cancellationToken)
    {
        if (request.ProjectId <= 0) return new BadRequestObjectResult(new { message = "请先选择 AiAgent 项目。" });
        if (request.Title?.Trim().Length > 160) return new BadRequestObjectResult(new { message = "会话名称最多 160 个字符。" });
        return new OkObjectResult(await _sessions.CreateEmptyAsync(await RequireUser(cancellationToken), request.ProjectId, request.Title, cancellationToken));
    }

    [HttpGet("{sessionId}")]
    public Task<ActionResult<ChatSessionDetailDto>> Get(string sessionId, CancellationToken cancellationToken, [FromQuery(Name = "after_message_id")] long? afterMessageId = null,
        [FromQuery] int? limit = null, [FromQuery(Name = "before_message_id")] long? beforeMessageId = null,
        [FromQuery(Name = "from_message_id")] long? fromMessageId = null)
        => new WebRequestAuthentication(_httpContextAccessor.HttpContext!, cancellationToken)
            .ReadAsync<ChatSessionDetailDto>(_authService, async (user, token) =>
            {
                if (limit is <= 0 || beforeMessageId is <= 0 || fromMessageId is <= 0 ||
                    (beforeMessageId.HasValue && fromMessageId.HasValue) ||
                    (afterMessageId.HasValue && (limit.HasValue || beforeMessageId.HasValue || fromMessageId.HasValue)))
                    return new BadRequestObjectResult(new { message = "会话翻页参数无效。" });
                var detail = await _sessions.GetAsync(user, sessionId, token, afterMessageId, limit, beforeMessageId, fromMessageId);
                if (detail == null) return new NotFoundObjectResult(new { message = "会话不存在。" });
                return detail;
            });

    [HttpGet("{sessionId}/questions")]
    public async Task<IActionResult> Questions(string sessionId, [FromQuery(Name = "before_message_id")] long beforeMessageId, CancellationToken cancellationToken)
    {
        var user = await RequireUser(cancellationToken);
        if (beforeMessageId <= 0) return new BadRequestObjectResult(new { message = "会话定位参数无效。" });
        var questions = await _sessions.QuestionsAsync(user, sessionId, beforeMessageId, cancellationToken);
        return questions == null ? new NotFoundResult() : new OkObjectResult(questions);
    }

    [HttpGet("{sessionId}/diagnostics")]
    public async Task<object> Diagnostics(string sessionId, CancellationToken cancellationToken)
        => new { traces = await _debugTraceStore.ListAsync(await RequireUser(cancellationToken), sessionId, cancellationToken) };

    [HttpPatch("{sessionId}")]
    public async Task<IActionResult> Rename(string sessionId, [FromBody] RenameChatSessionRequest request, CancellationToken cancellationToken)
        => await _sessions.RenameAsync(await RequireUser(cancellationToken), sessionId, request.Title, cancellationToken) ? new OkObjectResult(new { ok = true }) : new NotFoundObjectResult(new { message = "会话不存在。" });

    [HttpPost("{sessionId}/archive")]
    public async Task<IActionResult> Archive(string sessionId, CancellationToken cancellationToken)
        => await _sessions.ArchiveAsync(await RequireUser(cancellationToken), sessionId, cancellationToken) ? new OkObjectResult(new { archived = true }) : new NotFoundObjectResult(new { message = "会话不存在或已归档。" });

    [HttpPut("reorder")]
    public async Task<IActionResult> Reorder([FromBody] ReorderChatSessionsRequest request, CancellationToken cancellationToken)
        => await _sessions.ReorderAsync(await RequireUser(cancellationToken), request.SessionIds, cancellationToken) ? new OkObjectResult(new { ok = true }) : new BadRequestObjectResult(new { message = "会话排序数据无效。" });

    [HttpPatch("{sessionId}/meta")]
    public async Task<IActionResult> UpdateMetadata(string sessionId, [FromBody] UpdateChatSessionMetaRequest request, CancellationToken cancellationToken)
        => await _sessions.UpdateMetadataAsync(await RequireUser(cancellationToken), sessionId, request, cancellationToken) ? new OkObjectResult(new { ok = true }) : new BadRequestObjectResult(new { message = "会话属性无效或不存在。" });

    [HttpGet("project-preferences")]
    public async Task<object> ListProjectPreferences(CancellationToken cancellationToken)
        => new { preferences = await _sessions.ListProjectPreferencesAsync(await RequireUser(cancellationToken), cancellationToken) };

    [HttpPatch("projects/{projectId:long}/preference")]
    public async Task<IActionResult> UpdateProjectPreference(long projectId, [FromBody] UpdateChatProjectPreferenceRequest request, CancellationToken cancellationToken)
        => await _sessions.UpdateProjectPreferenceAsync(await RequireUser(cancellationToken), projectId, request, cancellationToken) ? new OkObjectResult(new { ok = true }) : new BadRequestObjectResult(new { message = "项目会话偏好无效或项目不存在。" });

    [HttpGet("sidebar-preference")]
    public async Task<ChatSidebarPreferenceDto> GetSidebarPreference(CancellationToken cancellationToken)
        => await _sessions.GetSidebarPreferenceAsync(await RequireUser(cancellationToken), cancellationToken);

    [HttpPatch("sidebar-preference")]
    public async Task<IActionResult> UpdateSidebarPreference([FromBody] UpdateChatSidebarPreferenceRequest request, CancellationToken cancellationToken)
        => await _sessions.UpdateSidebarPreferenceAsync(await RequireUser(cancellationToken), request, cancellationToken) ? new OkObjectResult(new { ok = true }) : new BadRequestObjectResult(new { message = "项目栏排序方式无效。" });

    [HttpDelete("{sessionId}")]
    public async Task<IActionResult> Delete(string sessionId, CancellationToken cancellationToken)
        => await _sessions.DeleteAsync(await RequireUser(cancellationToken), sessionId, cancellationToken) ? new OkObjectResult(new { deleted = true }) : new NotFoundObjectResult(new { message = "会话不存在。" });

    private async Task<AuthenticatedUser> RequireUser(CancellationToken cancellationToken) => await _authService.TryGetCurrentUserAsync(_httpContextAccessor.HttpContext!, cancellationToken) ?? throw new UnauthorizedAccessException();
}
