using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Admin;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.SignalR;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public sealed class MonitorSecrets(IDataProtectionProvider provider)
{
    readonly IDataProtector protector = provider.CreateProtector("aiagent.performance-monitor.connections.v1");
    public string Protect(string connection) => protector.Protect(connection);
    public string Unprotect(string connection) => protector.Unprotect(connection);
}

public static class PerformanceMonitorEndpoints
{
    public const string Route = "/api/v1/performance-monitor";
    public const string ProbeRoute = Route + "/host";
    public const string UploadRoute = Route + "/diagnostics/upload";

    public static void AddPerformanceMonitor(this IServiceCollection services)
    {
        services.AddSignalR();
        services.AddSingleton<MonitorSecrets>();
        services.AddSingleton<Storage>();
        services.AddSingleton<DiagnosticService>();
        services.AddSingleton<AiReviewer>();
        services.AddHttpClient("performance-monitor-diagnosis", client =>
        {
            client.Timeout = TimeSpan.FromSeconds(90);
            client.MaxResponseContentBufferSize = 1024 * 1024;
        }).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
        services.AddHostedService<Sampler>();
    }

    public static bool IsProbeUpload(HttpRequest request) =>
        HttpMethods.IsPost(request.Method) && string.Equals(request.Path.Value?.TrimEnd('/'), ProbeRoute, StringComparison.OrdinalIgnoreCase);

    public static bool CanIngestProbe(HttpContext context)
    {
        var expected = context.RequestServices.GetRequiredService<IConfiguration>()["PerformanceMonitor:ProbeKey"];
        var provided = context.Request.Headers["X-Agent-Key"];
        return !string.IsNullOrWhiteSpace(expected) && provided.Count == 1 &&
            CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(expected), Encoding.UTF8.GetBytes(provided.ToString()));
    }

    public static ValueTask<object?> RequireAdministrator(EndpointFilterInvocationContext context, EndpointFilterDelegate next) =>
        context.HttpContext.Features.Get<AuthenticatedUser>()?.IsAdministrator == true
            ? next(context) : ValueTask.FromResult<object?>(Results.StatusCode(StatusCodes.Status403Forbidden));

    internal static bool CanRead(HttpContext http, Target target)
    {
        var user = http.Features.Get<AuthenticatedUser>()!;
        return user.IsAdministrator || target.ProjectId is not long projectId ||
            http.RequestServices.GetRequiredService<IProjectAccessService>().CanAccess(user, projectId);
    }

    public static void MapPerformanceMonitor(this WebApplication app)
    {
        app.MapHub<MonitorHub>(Route + "/live");
        app.MapPost(ProbeRoute, IResult (HostSample host, Storage storage) =>
        {
            if (host.At < Sampler.Now - 604800 || !LogReader.ValidHost(host)) return Results.BadRequest();
            storage.Primary.SaveHost(host);
            return Results.NoContent();
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(128 * 1024));

        var api = app.MapGroup(Route);
        api.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            var user = http.Features.Get<AuthenticatedUser>();
            if (user == null) return Results.Unauthorized();
            if (user.IsCustomer) return Results.StatusCode(StatusCodes.Status403Forbidden);
            if (!user.IsAdministrator)
            {
                foreach (var argument in context.Arguments)
                {
                    var targetId = argument switch
                    {
                        DiagnosticFilter filter => filter.TargetId,
                        PeriodRequest period => period.TargetId,
                        AskRequest ask => ask.Filter?.TargetId,
                        _ => null
                    };
                    if (!string.IsNullOrEmpty(targetId) &&
                        http.RequestServices.GetRequiredService<Storage>().Targets().FirstOrDefault(t => t.Id == targetId) is { } target &&
                        !CanRead(http, target)) return Results.StatusCode(403);
                }
            }
            if (!HttpMethods.IsGet(http.Request.Method) || http.Request.Query["export"] == "true")
            {
                var storage = http.RequestServices.GetRequiredService<Storage>();
                var action = $"{user.Username} {http.Request.Method} {http.Request.Path}";
                storage.Primary.Audit(action[..Math.Min(action.Length, 500)], http.Connection.RemoteIpAddress?.ToString() ?? "");
            }
            return await next(context);
        });
        api.MapDiagnostics();
        api.MapGet("/profile", (HttpContext context, Storage storage) =>
        {
            var user = context.Features.Get<AuthenticatedUser>()!;
            return new { Login = user.Username, Role = user.IsAdministrator ? "admin" : "user", storage.Seconds, storage.Provider };
        });
        api.MapGet("/branding", (Storage storage) => new { Name = storage.PlatformName });
        api.MapPut("/branding", IResult (Branding input, Storage storage) =>
        {
            var name = input.Name?.Trim() ?? "";
            if (!Regex.IsMatch(name, @"\A[\p{L}\p{N}][\p{L}\p{N} _·.（）()-]{0,23}\z"))
                return Results.BadRequest("名称需为 1 至 24 个字符，以文字或数字开头，可含空格、点、括号、短横线和下划线");
            storage.Rename(name);
            return Results.Ok(new { Name = name });
        }).AddEndpointFilter(RequireAdministrator);
        api.MapPut("/settings", async Task<IResult> (IntervalInput input, Storage storage, IHubContext<MonitorHub> hub) =>
        {
            if (input.Seconds is < 2 or > 300) return Results.BadRequest("采样间隔应为 2 至 300 秒");
            storage.ChangeInterval(input.Seconds);
            await hub.Clients.All.SendAsync("interval", input.Seconds);
            return Results.Ok(input);
        }).AddEndpointFilter(RequireAdministrator);
        MapInstances(api);
    }

    static void MapInstances(RouteGroupBuilder api)
    {
        api.MapGet("/targets", (HttpContext http, Storage storage) => storage.Targets().Where(t => CanRead(http, t)).ToArray());
        api.MapPut("/targets/{id}/sampling", async Task<IResult> (string id, SamplingInput input, Storage storage, IHubContext<MonitorHub> hub) =>
        {
            if (input.Paused is not bool paused) return Results.BadRequest("请指定暂停或恢复采集。");
            var target = storage.SetPaused(id, paused);
            if (target == null) return Results.BadRequest("实例不存在或不能暂停。");
            await hub.Clients.All.SendAsync("targetsChanged");
            return Results.Ok(target);
        }).AddEndpointFilter(RequireAdministrator);
        api.MapGet("/hosts", (Storage storage) => storage.Primary.Hosts(Sampler.Now).Select(h =>
            new { h.HostId, h.At, h.Cpu, h.Interval, h.AvailableGb, h.DiskMs, h.Rx, h.Tx }));
        api.MapGet("/minutes", IResult (string id, long? end, Storage storage, HttpContext http) =>
            !storage.Targets().Any(t => t.Id == id && CanRead(http, t)) || end < 0 ? Results.BadRequest() :
                Results.Ok(storage.For(id).Minutes(id, Math.Min(Sampler.Now, end ?? Sampler.Now))));
        api.MapGet("/targets/{id}/edit", IResult (string id, Storage storage, MonitorSecrets secrets) =>
        {
            var target = storage.Targets().FirstOrDefault(t => t.Id == id && id != Demo.Target.Id);
            if (target == null) return Results.BadRequest("找不到已接入的实例。");
            try { return Results.Ok(ConnectionInput.Editor(target, secrets.Unprotect(storage.Primary.Secret(id)))); }
            catch (Exception ex) when (ex is CryptographicException or ArgumentException or FormatException)
            { return Results.BadRequest("无法读取连接配置，请检查服务运行账户与配置格式。"); }
        }).AddEndpointFilter(RequireAdministrator);
        api.MapPost("/targets/{actionName}", ConfigureTarget).AddEndpointFilter(RequireAdministrator);
        api.MapPost("/targets/{id}/probe", async Task<IResult> (string id, Storage storage, MonitorSecrets secrets, CancellationToken ct) =>
        {
            var target = storage.Targets().FirstOrDefault(t => t.Id == id && id != Demo.Target.Id);
            if (target == null) return Results.BadRequest("找不到已接入的实例。");
            string connection;
            try { connection = secrets.Unprotect(storage.Primary.Secret(id)); }
            catch (CryptographicException) { return Results.BadRequest("连接配置无法解密，请核对服务运行账户。"); }
            var databases = target.Engine == "SQL Server" ? SqlDatabaseScope.For(target, connection) : null;
            return Results.Ok(await DatabaseProbe.Run(target.Name, target.Engine, connection, target.Warn, ct, databases));
        }).AddEndpointFilter(RequireAdministrator);
        api.MapDelete("/targets/{id}", async Task<IResult> (string id, Storage storage, IHubContext<MonitorHub> hub) =>
        {
            if (id == Demo.Target.Id) return Results.BadRequest();
            storage.RemoveTarget(id);
            await hub.Clients.All.SendAsync("targetsChanged");
            return Results.NoContent();
        }).AddEndpointFilter(RequireAdministrator);
        api.MapGet("/window", IResult (string id, int minutes, long? end, bool? export, Storage storage, HttpContext http) =>
        {
            var target = storage.Targets().FirstOrDefault(t => t.Id == id);
            if (target == null || !CanRead(http, target) || minutes is < 1 or > 120 || end < 0) return Results.BadRequest();
            var until = Math.Min(end ?? Sampler.Now, Sampler.Now);
            var window = storage.For(id).Query(target, until, minutes);
            if (target.Engine == "Oracle" && window.Frame != null) window = window with { Frame = storage.Catalog.Resolve(id, window.Frame) };
            if (export != true) return Results.Ok(window);
            return Results.File(System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(new { target, until, minutes, window }),
                "application/json", $"{storage.PlatformName}-{until}.json");
        });
    }

    static async Task<IResult> ConfigureTarget(string actionName, string? id, ConnectionInput input, HttpContext http,
        Storage storage, MonitorSecrets secrets, CancellationToken ct)
    {
        if (actionName is not ("test" or "add" or "probe" or "update" or "databases")) return Results.NotFound();
        if (actionName == "update" && id == null || actionName == "add" && id != null) return Results.BadRequest("请检查实例编号");
        var discover = actionName == "databases";
        if (discover && input.Engine != "SQL Server") return Results.BadRequest("仅 SQL Server 支持检索数据库。");
        var current = id == null ? null : storage.Targets().FirstOrDefault(t => t.Id == id && id != Demo.Target.Id);
        if (id != null && (current == null || current.Engine != input.Engine)) return Results.BadRequest("实例不存在或数据库类型不匹配");
        string? expectedSecret = null;
        string? savedConnection = null;
        bool connected = false;
        try
        {
            // Discovery needs only the server identity. Never return the saved password to the browser.
            if (discover) input = input with { Database = "master", Databases = null, Name = "检索", HostId = "", Warn = 30, Critical = 120 };
            if (current != null)
            {
                expectedSecret = storage.Primary.Secret(current.Id);
                if (string.IsNullOrEmpty(input.Password))
                {
                    var stored = secrets.Unprotect(expectedSecret);
                    var editor = ConnectionInput.Editor(current, stored);
                    if (discover) input = input with { Database = editor.Database };
                    if (!input.SameLogin(editor))
                        return Results.BadRequest(new ConnectionFailure("validation", "连接地址、连接库、监控账号或证书设置有变更，请重新输入密码。", "password"));
                    input.Validate(requirePassword: false);
                    savedConnection = stored;
                }
            }
            var connection = savedConnection ?? input.Build();
            if (input.ProjectId is not long projectId || projectId < 1)
                throw new ConnectionFieldException("projectId", "请选择所属项目。");
            if (!http.RequestServices.GetRequiredService<IProjectAccessService>().CanAccess(http.Features.Get<AuthenticatedUser>()!, projectId))
                return Results.StatusCode(403);
            if (current?.ProjectId != null && current.ProjectId != projectId && actionName == "update" && !input.MoveHistory)
                throw new ConnectionFieldException("projectId", "变更项目会转移历史数据，请确认后再保存。");

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(10));
            if (discover) return Results.Ok(await SqlDatabaseScope.Discover(connection, timeout.Token));
            var databases = input.Engine == "SQL Server" ? input.SelectedDatabases() : null;
            if (actionName == "probe")
                return Results.Ok(await DatabaseProbe.Run(input.Name, input.Engine, connection, input.Warn, ct, databases));
            await using var db = Collectors.Connect(input.Engine, connection);
            await db.OpenAsync(timeout.Token);
            connected = true;
            if (databases != null) await SqlDatabaseScope.Verify(db, databases, timeout.Token);
            await Collectors.Snapshot(db, input.Warn, timeout.Token, test: true, databases: databases);
            var target = new Target(id ?? Guid.NewGuid().ToString("N"), input.Name, input.Engine, input.HostId, input.Warn,
                input.Critical, projectId, databases, current?.Paused ?? false);
            if (actionName == "test") return Results.Ok(target);
            var saved = storage.SaveTarget(target, secrets.Protect(connection), actionName == "add", expectedSecret);
            if (saved == null) return Results.BadRequest("实例已被移除或修改，请刷新后重试。");
            await http.RequestServices.GetRequiredService<IHubContext<MonitorHub>>().Clients.All.SendAsync("targetsChanged");
            return Results.Ok(saved);
        }
        catch (ConnectionFieldException ex) { return Results.BadRequest(new ConnectionFailure("validation", ex.Message, ex.Field)); }
        catch (CryptographicException) { return Results.BadRequest(new ConnectionFailure("validation", "无法解密原配置，请重新输入密码。", "password")); }
        catch (Exception ex) when (ex is ArgumentException or FormatException)
        { return Results.BadRequest(new ConnectionFailure("validation", "无法解析连接配置，请核对服务器地址、数据库和连接选项。")); }
        catch (Exception ex) when (!ct.IsCancellationRequested) { return Results.BadRequest(DatabaseProbe.DescribeFailure(ex, connected)); }
    }

    sealed record SamplingInput(bool? Paused);
    sealed record Branding(string? Name);
    sealed record IntervalInput(int Seconds);
}
