using System.Text.Json;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.Admin;

internal static class AdminHealthEndpoint
{
    internal const string Route = "/api/v1/admin/health";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
    };

    internal static async Task<IResult> ReadAsync(HttpContext context, AdminHealthService health, CancellationToken cancellationToken)
    {
        context.Response.Headers.CacheControl = "no-store";
        // The API auth middleware already checked the browser session against the database.
        var user = context.Features.Get<AuthenticatedUser>();
        if (user is null) return Results.Json(new { message = "请先登录。" }, statusCode: StatusCodes.Status401Unauthorized);
        if (!user.IsAdministrator)
            return Results.Json(new { message = "仅管理员可查看系统健康度。" }, statusCode: StatusCodes.Status403Forbidden);
        return Results.Json(await health.ReadAsync(cancellationToken), Json);
    }
}
