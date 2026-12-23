using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Services.Auth;
using Furion.DynamicApiController;
using Microsoft.AspNetCore.Http.Features;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;

namespace AiAgent.Backend.Services.Bots;

[DynamicApiController]
[ApiDescriptionSettings("v1", KeepName = true)]
[Route("api/v1/bots")]
public sealed class BotAppService(IHttpContextAccessor context, IAuthService auth, BotService bots) : IDynamicApiController
{
    private async Task<IActionResult> Run(Func<AuthenticatedUser, object> action)
    {
        var http = context.HttpContext!;
        var user = await auth.TryGetCurrentUserAsync(http, http.RequestAborted);
        if (user == null) return new UnauthorizedResult();
        try { return new OkObjectResult(action(user)); }
        catch (BotError error) { return new ObjectResult(new { message = error.Message }) { StatusCode = error.Status }; }
    }

    [HttpGet("library")]
    public Task<IActionResult> Library() => Run(user => bots.Library(user));

    [HttpPost("heartbeat")]
    public Task<IActionResult> Heartbeat([FromBody] BotHeartbeat? input = null) =>
        Run(user => { bots.Heartbeat(user, input?.IdleSeconds ?? 0, input?.Activity); return new { ok = true }; });

    [HttpGet("directory")]
    public Task<IActionResult> Directory() => Run(user => bots.DirectoryFor(user));

    [HttpPost("direct")]
    public Task<IActionResult> Direct([FromBody] BotDirect input) => Run(user => bots.Direct(user, input));

    [HttpGet("rooms/{id}/entries/{post:long}/images/{image}")]
    public async Task<IActionResult> Image(string id, long post, string image, CancellationToken cancellationToken)
    {
        var http = context.HttpContext!;
        var user = await auth.TryGetCurrentUserAsync(http, cancellationToken);
        if (user == null) return new UnauthorizedResult();
        try
        {
            var item = await bots.ImageAsync(user, id, post, image, cancellationToken);
            http.Response.Headers.CacheControl = "private, no-store";
            return item == null ? new NotFoundResult() : new PhysicalFileResult(item.Path, item.ContentType);
        }
        catch (BotError) { return new NotFoundResult(); }
    }

    [HttpGet("contacts")]
    public Task<IActionResult> Contacts() => Run(user => bots.DirectoryFor(user, false).Contacts);

    [HttpGet("inbox")]
    public Task<IActionResult> Inbox() => Run(bots.Inbox);

    [HttpPost("rooms/{id}/read")]
    public Task<IActionResult> Read(string id, [FromBody] BotRead input) =>
        Run(user => new { ok = bots.MarkRead(user, id, input) });

    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web);

    [HttpGet("events")]
    public async Task Events(CancellationToken cancellationToken)
    {
        var http = context.HttpContext!;
        var user = await auth.TryGetCurrentUserAsync(http, cancellationToken);
        if (user == null) { http.Response.StatusCode = 401; return; }
        using var subscription = bots.Subscribe(user);
        var response = http.Response;
        response.ContentType = "text/event-stream; charset=utf-8";
        response.Headers.CacheControl = "private, no-store, no-transform";
        response.Headers["X-Accel-Buffering"] = "no";
        http.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();
        async Task Write(object data)
        {
            await response.WriteAsync("data: " + JsonSerializer.Serialize(data, WebJson) + "\n\n", cancellationToken);
            await response.Body.FlushAsync(cancellationToken);
        }
        try
        {
            await Write(new { kind = "ready" });
            var reader = subscription.Reader;
            var checkAt = Environment.TickCount64 + 45000;
            while (!cancellationToken.IsCancellationRequested)
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                timeout.CancelAfter(TimeSpan.FromSeconds(15));
                try { if (!await reader.WaitToReadAsync(timeout.Token)) return; }
                catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
                {
                    await response.WriteAsync(": keep-alive\n\n", cancellationToken);
                    await response.Body.FlushAsync(cancellationToken);
                }
                var batch = new HashSet<TeamEvents.Notice>();
                if (reader.TryPeek(out _))
                {
                    await Task.Delay(45, cancellationToken);
                    while (batch.Count < 64 && reader.TryRead(out var item)) batch.Add(item);
                }
                var checkProjects = Environment.TickCount64 >= checkAt;
                if (checkProjects || batch.Any(x => x.Kind == "room"))
                {
                    var current = await auth.TryGetCurrentUserAsync(http, cancellationToken);
                    if (current == null || current.Id != user.Id || current.Role != user.Role) return;
                    user = current;
                    if (checkProjects)
                    {
                        if (!bots.SameProjects(subscription, user)) return;
                        checkAt = Environment.TickCount64 + 45000;
                    }
                }
                foreach (var notice in batch)
                {
                    var id = notice.Room;
                    if (notice.Kind == "progress" && batch.Contains(new("room", id))) continue;
                    // Only room frames carry content. Recheck the actual audience and project after dequeue.
                    var room = notice.Kind == "room" ? bots.EventRoom(user, id!) : null;
                    await Write(new { kind = notice.Kind, id, notice.Version, room });
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { }
        catch (IOException) when (cancellationToken.IsCancellationRequested) { }
    }

    [HttpGet("models")]
    public async Task<IActionResult> Models(CancellationToken cancellationToken)
    {
        var user = await auth.TryGetCurrentUserAsync(context.HttpContext!, cancellationToken);
        if (user == null) return new UnauthorizedResult();
        return new OkObjectResult(await bots.ModelCatalogAsync(cancellationToken));
    }

    [HttpPut("rooms/{id}/model")]
    public Task<IActionResult> SetModel(string id, [FromBody] BotModelSelection selection) =>
        Run(user => bots.SetModel(user, id, selection));

    [HttpPut("rooms/{id}/settings")]
    public Task<IActionResult> Settings(string id, [FromBody] BotSettings input) =>
        Run(user => bots.Configure(user, id, input));

    [HttpPost("rooms")]
    public Task<IActionResult> Create([FromBody] BotCreate input) => Run(user => bots.Create(user, input));

    [HttpGet("rooms/{id}")]
    public Task<IActionResult> Detail(string id, [FromQuery] long? before) => Run(user => bots.Detail(user, id, before));

    [HttpGet("rooms/{id}/progress")]
    public Task<IActionResult> Progress(string id) => Run(user => bots.Progress(user, id));

    [HttpGet("rooms/{id}/live")]
    public Task<IActionResult> Live(string id) => Run(user => bots.Live(user, id));

    [HttpPut("rooms/{id}/group")]
    public Task<IActionResult> UpdateGroup(string id, [FromBody] BotGroupUpdate input) =>
        Run(user => bots.UpdateGroup(user, id, input));

    [HttpPost("rooms/{id}/messages")]
    public async Task<IActionResult> Send(string id, [FromBody] BotSend input, CancellationToken cancellationToken)
    {
        var user = await auth.TryGetCurrentUserAsync(context.HttpContext!, cancellationToken);
        if (user == null) return new UnauthorizedResult();
        try { return new OkObjectResult(new { id = await bots.PostAsync(user, id, input, cancellationToken) }); }
        catch (BotError error) { return new ObjectResult(new { message = error.Message }) { StatusCode = error.Status }; }
    }

    [HttpPost("rooms/{id}/turns/{entry:long}/{actionName}")]
    public Task<IActionResult> Control(string id, long entry, string actionName) => Run(user =>
    {
        if (actionName is not ("retry" or "stop")) throw new BotError("操作无效。");
        bots.Control(user, id, entry, actionName == "retry");
        return new { ok = true };
    });

    [HttpPut("rooms/{id}/files")]
    public Task<IActionResult> Save(string id, [FromBody] BotSave input) => Run(user => bots.Save(user, id, input));

    [HttpGet("rooms/{id}/history")]
    public Task<IActionResult> History(string id, [FromQuery] string file) => Run(user => bots.History(user, id, file));

    [HttpPost("rooms/{id}/patrol")]
    public Task<IActionResult> Patrol(string id) => Run(user => { bots.Patrol(user, id); return new { ok = true }; });

    [HttpPost("rooms/{id}/dismiss")]
    public Task<IActionResult> Dismiss(string id, [FromBody] BotDismiss input) => Run(user => { bots.Dismiss(user, id, input.Key); return new { ok = true }; });
}
