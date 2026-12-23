using AiAgent.Backend.Dtos.ImageStudio;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using Furion.DynamicApiController;
using Microsoft.AspNetCore.Mvc;

namespace AiAgent.Backend.Services.ImageStudio;

[DynamicApiController]
[ApiDescriptionSettings("v1", KeepName = true)]
[Route("api/v1/image-studio")]
public sealed class DesignImageAppService(IAuthService auth, IProjectAccessService access, IHttpContextAccessor context,
    DesignImageGenerator generator) : IDynamicApiController
{
    [HttpPost("{project:long}/generate-cli")]
    [RequestSizeLimit(12 * 1024 * 1024)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> Generate([FromRoute] long project, [FromBody] DesignImageRequest request, CancellationToken ct)
    {
        return await ExecuteAsync(project, request, false, ct);
    }

    [HttpPost("{project:long}/plan-cli")]
    [RequestSizeLimit(12 * 1024 * 1024)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<IActionResult> Plan([FromRoute] long project, [FromBody] DesignImageRequest request, CancellationToken ct)
        => ExecuteAsync(project, request, true, ct);

    private async Task<IActionResult> ExecuteAsync(long project, DesignImageRequest request, bool plan, CancellationToken ct)
    {
        var user = await auth.TryGetCurrentUserAsync(context.HttpContext!, ct);
        if (user == null || user.IsCustomer || !access.CanAccess(user, project)) return new StatusCodeResult(403);
        try
        {
            if (plan) return new OkObjectResult(await generator.PlanAsync(request, ct));
            return new FileContentResult(await generator.GenerateAsync(request, ct), "image/png");
        }
        catch (DesignImageException e) { return new BadRequestObjectResult(new { message = e.Message }); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return new ObjectResult(new { message = "生成超时，请稍后再试。" }) { StatusCode = 504 };
        }
        catch (Exception e) when (e is HttpRequestException or IOException or System.Text.Json.JsonException or FormatException)
        {
            return new ObjectResult(new { message = "Codex CLI 通信失败或返回格式无效。" }) { StatusCode = 502 };
        }
    }
}
