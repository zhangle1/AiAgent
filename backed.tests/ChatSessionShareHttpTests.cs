using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Reflection;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.OpenApi.Models;
using SqlSugar;

namespace AiAgent.Backend.Tests;

[Collection("Swagger metadata")]
public sealed class ChatSessionShareHttpTests
{
    [Fact]
    public async Task OnlyOwnerPublishesSelectedSnapshotAndGuestCanReadUntilRevocation()
    {
        using var fixture = new ChatGoalTests.Fixture();
        fixture.Db.CodeFirst.InitTables(typeof(AiChatSessionShare), typeof(AiUser), typeof(AiCodeProject), typeof(AiUserCodeProject));
        var projectId = fixture.Db.Insertable(new AiCodeProject { DisplayName = "private project" }).ExecuteReturnBigIdentity();
        fixture.Db.Insertable(new AiUser { Id = "owner", Username = "owner" }).ExecuteCommand();
        fixture.Db.Insertable(new AiUserCodeProject { UserId = "owner", CodeProjectId = projectId }).ExecuteCommand();
        fixture.Db.Updateable<AiChatSession>().SetColumns(row => new AiChatSession { CodeProjectId = projectId, Title = "private title" })
            .Where(row => row.Id == "session").ExecuteCommand();
        long Add(string content, string role = "assistant") => fixture.Db.Insertable(new AiChatMessage
        {
            SessionId = "session", Role = role, Content = content, Thinking = "private thinking", MetadataJson = "{\"attachment\":\"private\"}"
        }).ExecuteReturnBigIdentity();
        var question = Add("private question", "user");
        var first = Add("## Shareable reply");
        Add("unselected reply");

        var assembly = typeof(ChatSessionShareAppService).Assembly;
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            Args = [], ContentRootPath = fixture.Root, EnvironmentName = "Testing", ApplicationName = assembly.FullName
        });
        builder.Configuration.Sources.Clear();
        builder.Configuration.AddInMemoryCollection();
        builder.Inject();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddControllers().AddApplicationPart(assembly).AddDynamicApiControllers().AddControllersAsServices();
        builder.Services.AddSwaggerGen(options =>
        {
            options.SwaggerDoc("Settings", new OpenApiInfo { Title = "Settings", Version = "Settings" });
            options.SwaggerDoc("v1", new OpenApiInfo { Title = "Backend", Version = "v1" });
        });
        builder.Services.AddHttpContextAccessor();
        builder.Services.AddSingleton<IDataProtectionProvider, EphemeralDataProtectionProvider>();
        builder.Services.AddSingleton<ISqlSugarClient>(fixture.Db);
        builder.Services.AddSingleton(DispatchProxy.Create<IAuthService, FeedbackHttpTests.TestAuth>());
        builder.Services.AddSingleton<ChatSessionShareService>();
        await using var app = builder.Build();
        app.UseDeveloperExceptionPage();
        app.UseInject();
        app.Use(async (context, next) =>
        {
            if (context.Request.Path.StartsWithSegments("/api/v1") && !ChatSessionShareAppService.IsPublicRead(context.Request) &&
                await context.RequestServices.GetRequiredService<IAuthService>().TryGetCurrentUserAsync(context, context.RequestAborted) == null)
            {
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }
            await next();
        });
        app.MapControllers();
        await app.StartAsync();
        var address = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single());
        using var owner = new HttpClient(new HttpClientHandler { UseProxy = false }) { BaseAddress = address };
        owner.DefaultRequestHeaders.Add("X-Test-User", "owner");
        using var other = new HttpClient(new HttpClientHandler { UseProxy = false }) { BaseAddress = address };
        other.DefaultRequestHeaders.Add("X-Test-User", "other");
        using var guest = new HttpClient(new HttpClientHandler { UseProxy = false }) { BaseAddress = address };
        const string manage = "/api/v1/sessions/session/share";
        using var unauthenticated = await guest.GetAsync(manage);
        Assert.True(unauthenticated.StatusCode == HttpStatusCode.Unauthorized, await unauthenticated.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync(manage)).StatusCode);
        var preview = (await owner.GetFromJsonAsync<ChatSessionShareState>(manage))!;
        Assert.Equal(2, preview.Answers.Count);
        Assert.Null(preview.Link);
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync("/api/v1/session-shares/session")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await owner.PostAsJsonAsync(manage,
            new PublishChatSessionShareRequest([question], preview.PreviewRevision))).StatusCode);

        Add("appended before publishing");
        var stale = new PublishChatSessionShareRequest([first], preview.PreviewRevision);
        Assert.Equal(HttpStatusCode.Conflict, (await owner.PostAsJsonAsync(manage, stale)).StatusCode);
        preview = (await owner.GetFromJsonAsync<ChatSessionShareState>(manage))!;
        var selection = new PublishChatSessionShareRequest([first], preview.PreviewRevision);
        Assert.Equal(HttpStatusCode.Unauthorized, (await guest.PostAsJsonAsync(manage, selection)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.PostAsJsonAsync(manage, selection)).StatusCode);
        using var creation = await owner.PostAsJsonAsync(manage, selection);
        creation.EnsureSuccessStatusCode();
        var link = (await creation.Content.ReadFromJsonAsync<ChatSessionShareLink>())!;
        Assert.Equal(43, link.Token!.Length);
        Assert.Equal(link.Token, (await owner.GetFromJsonAsync<ChatSessionShareState>(manage))!.Link?.Token);
        Assert.NotEqual(link.Token, fixture.Db.Queryable<AiChatSessionShare>().Single().ProtectedToken);
        var publicRoute = "/api/v1/session-shares/" + link.Token;
        Add("appended after publishing");
        using var response = await guest.GetAsync(publicRoute);
        response.EnsureSuccessStatusCode();
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Contains("noindex", response.Headers.GetValues("X-Robots-Tag").Single());
        Assert.Equal(["## Shareable reply"], (await response.Content.ReadFromJsonAsync<PublicChatSessionShare>())!.Answers);
        var body = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain("private", body);
        Assert.DoesNotContain("session", body);
        Assert.DoesNotContain(link.Token, body);
        Assert.Equal(HttpStatusCode.Unauthorized, (await guest.DeleteAsync(publicRoute)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.DeleteAsync(manage)).StatusCode);

        fixture.Db.Deleteable<AiUserCodeProject>().Where(row => row.UserId == "owner").ExecuteCommand();
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(publicRoute)).StatusCode);
        fixture.Db.Insertable(new AiUserCodeProject { UserId = "owner", CodeProjectId = projectId }).ExecuteCommand();
        Assert.Equal(HttpStatusCode.OK, (await owner.DeleteAsync(manage)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(publicRoute)).StatusCode);
        await app.StopAsync();
    }
}
