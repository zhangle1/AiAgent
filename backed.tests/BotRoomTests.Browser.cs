using System.Diagnostics;
using System.IO;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Parsing;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using System.Reflection;
using AiAgent.Backend.Entities.Task;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Bots;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace AiAgent.Backend.Tests;

public sealed partial class BotRoomTests
{
    // Opt-in browser test. Only Bot and test attachment routes are exposed on an ephemeral loopback port.
    [Fact]
    public async Task Browser_round_trip()
    {
        var url = Environment.GetEnvironmentVariable("AIAGENT_BOT_TEST_URL");
        if (string.IsNullOrEmpty(url)) return;
        db.Insertable(new AiProjectTask { UserId = user.Id, CodeProjectId = 1, Title = "核对报工数量", Status = "todo" }).ExecuteCommand();
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = Path.GetTempPath() });
        builder.Services.AddHttpContextAccessor();
        builder.Services.AddSingleton(DispatchProxy.Create<IAuthService, FixtureAuth>());
        AddContact();
        var root = Directory.CreateTempSubdirectory("aiagent-bot-media-");
        builder.Configuration.Sources.Clear();
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["ChatAttachments:RootPath"] = root.FullName });
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var images = new ChatImageAttachmentService(builder.Configuration, NullLogger<ChatImageAttachmentService>.Instance);
        var parser = new DocumentParsingService(null!, NullLogger<DocumentParsingService>.Instance);
        var files = new ChatFileAttachmentService(builder.Configuration, parser, NullLogger<ChatFileAttachmentService>.Instance);
        var events = new TeamEvents();
        var service = new BotService(db, new ProjectAccessService(db), provider, provider, NullLogger<BotService>.Instance,
            new CodexModelPolicyService(db), provider, provider, images, files, new ImageOcrPolicyService(db), events: events);
        builder.Services.AddSingleton(service);
        builder.Services.AddHostedService<BotWorker>();
        builder.Services.AddControllers().ConfigureApplicationPartManager(manager =>
        {
            manager.ApplicationParts.Clear();
            manager.FeatureProviders.Add(new OnlyBotController());
        });
        await using var app = builder.Build();
        HttpContext? guestStream = null;
        app.Use(async (ctx, next) =>
        {
            if (ctx.Request.Path == "/api/v1/bots/events" && FixtureAuth.Current(ctx).Id == guest.Id)
                Interlocked.Exchange(ref guestStream, ctx);
            try { await next(); }
            finally { Interlocked.CompareExchange(ref guestStream, null, ctx); }
        });
        app.MapPost("/fixture-disconnect", () =>
        {
            var stream = Interlocked.Exchange(ref guestStream, null);
            if (stream == null) return Results.NotFound();
            stream.Abort();
            return Results.Ok();
        });
        var session = new AiChatSession { UserId = user.Id, CodeProjectId = 1 };
        db.Insertable(session).ExecuteCommand();
        var store = new ChatCommandStore(db, events);
        IDisposable? live = null;
        app.MapPost("/fixture-task/{state}", (string state) =>
        {
            live?.Dispose();
            live = state == "start" ? store.Begin(new ChatCompleteRequest { SessionId = session.Id,
                RuntimeUserId = user.Id, CodeProjectId = 1, CommandId = Key(), Message = "task" }, user) : null;
            return Results.Ok();
        });
        provider.StreamGate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        app.MapPost("/fixture-release", () => provider.StreamGate.TrySetResult());
        app.MapPost("/fixture-hold", () =>
        {
            provider.StreamGate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            return Results.Ok();
        });
        app.MapPost("/api/v1/chat/attachments/{kind}", async (HttpContext ctx, string kind, CancellationToken ct) =>
        {
            var account = FixtureAuth.Current(ctx);
            var file = (await ctx.Request.ReadFormAsync(ct)).Files.Single();
            if (kind == "files") return Results.Json(await files.SaveAsync(account, file, ct));
            return Results.Json(kind == "drawings" ? await images.SaveDrawingAsync(account, file, ct) : await images.SaveAsync(account, file, ct));
        });
        app.MapGet("/api/v1/chat/attachments/{id}/preview", async (HttpContext ctx, string id, CancellationToken ct) =>
        {
            var img = await images.OpenTemporaryImageAsync(FixtureAuth.Current(ctx), id, ct);
            return img == null ? Results.NotFound() : Results.File(img.Path, img.ContentType);
        });
        app.MapControllers();
        await app.StartAsync();
        try
        {
            var info = new ProcessStartInfo("node") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, StandardErrorEncoding = System.Text.Encoding.UTF8 };
            info.ArgumentList.Add(Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../front/tests/bots.browser.mjs")));
            info.Environment["BOT_FIXTURE_URL"] = app.Urls.Single();
            using var browser = Process.Start(info)!;
            var errors = await browser.StandardError.ReadToEndAsync();
            await browser.WaitForExitAsync();
            Assert.True(browser.ExitCode == 0, errors);
            Assert.Equal(5, provider.Inputs.Count);
            Assert.Contains("跟进评审", provider.Inputs[3]);
            Assert.Equal(3, provider.CodexRequests.Count);
            Assert.Equal(2, provider.CodexRequests.First().LocalImagePaths.Count);
            Assert.Contains("CHECK_DOCUMENT", provider.CodexRequests.First().ServerAttachmentContext);
            Assert.Single(provider.CodexRequests.Last().LocalImagePaths);
            Assert.Contains("GROUP_DOCUMENT", provider.CodexRequests.Last().ServerAttachmentContext);
            Assert.All(provider.CodexRequests, request =>
            {
                Assert.Equal("gpt-6.2-sol", request.CodexModelId);
                Assert.Equal("medium", request.CodexReasoningEffort);
                Assert.Equal("read-only", request.CodexSandboxMode);
            });
            Assert.Contains("ALPHA_ONLY", provider.Inputs[0]);
            Assert.Single(provider.Inputs.Skip(1), text => text.Contains("ALPHA_ONLY"));
        }
        finally { live?.Dispose(); await app.StopAsync(); root.Delete(true); }
    }

    private sealed class OnlyBotController : IApplicationFeatureProvider<ControllerFeature>
    {
        public void PopulateFeature(IEnumerable<ApplicationPart> parts, ControllerFeature feature)
            => feature.Controllers.Add(typeof(BotAppService).GetTypeInfo());
    }

    public class FixtureAuth : DispatchProxy
    {
        public static AuthenticatedUser Current(HttpContext ctx) => ctx.Request.Headers["X-Fixture-User"] == "guest"
            ? new("guest", "同事", "user") : new("owner", "fixture", "admin");

        protected override object? Invoke(MethodInfo? method, object?[]? args) =>
            method?.Name == nameof(IAuthService.TryGetCurrentUserAsync)
                ? Task.FromResult(Current((HttpContext)args![0]!))
                : throw new NotSupportedException();
    }
}
