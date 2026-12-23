using System.Globalization;
using System.Text.Json;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.Admin;

internal static class AdminHealthEndpoint
{
    internal const string Route = "/api/v1/admin/health";
    internal const string HistoryRoute = Route + "/history";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
    };

    internal static async Task<IResult> ReadAsync(HttpContext context, AdminHealthService health, CancellationToken cancellationToken)
    {
        if (DenyUnlessAdministrator(context) is { } denied) return denied;
        return Results.Json(await health.ReadAsync(cancellationToken), Json);
    }

    internal static async Task<IResult> ReadHistoryAsync(HttpContext context, AdminHealthHistoryStore history,
        string? period, string? through, CancellationToken cancellationToken)
    {
        if (DenyUnlessAdministrator(context) is { } denied) return denied;
        var granularity = period switch
        {
            null or "day" => AdminHealthPeriod.Day,
            "month" => AdminHealthPeriod.Month,
            "year" => AdminHealthPeriod.Year,
            _ => (AdminHealthPeriod?)null
        };
        if (granularity is null) return Results.BadRequest(new { message = "汇总周期只能是日、月或年。" });
        var today = history.Today;
        var end = today;
        if (through is not null && (!DateOnly.TryParseExact(through, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out end)
            || end < new DateOnly(2000, 1, 1) || end > today))
            return Results.BadRequest(new { message = "截至日期必须为 2000-01-01 至北京时间今天之间的日期。" });

        return Results.Json(await history.ReadAsync(granularity.Value, end, cancellationToken), Json);
    }

    private static IResult? DenyUnlessAdministrator(HttpContext context)
    {
        context.Response.Headers.CacheControl = "no-store";
        // The API auth middleware already checked the browser session against the database.
        var user = context.Features.Get<AuthenticatedUser>();
        if (user is null) return Results.Json(new { message = "请先登录。" }, statusCode: StatusCodes.Status401Unauthorized);
        if (!user.IsAdministrator)
            return Results.Json(new { message = "仅管理员可查看系统健康度。" }, statusCode: StatusCodes.Status403Forbidden);
        return null;
    }
}
