using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;
using AiAgent.Backend.Dtos.CodeDelivery;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.CodeDelivery;
using AiAgent.Backend.Services.WorkCanvas;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.OpenApi.Models;

namespace AiAgent.Backend.Tests;

[Collection("Swagger metadata")]
public sealed class CanvasCollaborationHttpTests
{
    [Fact]
    public async Task EmptyCanvasCanPlanParallelWorkReopenAndDeliverAnAcceptedGitSnapshot()
    {
        using var fixture = new CanvasCollaborationTests();
        await fixture.VerifyEmptyCanvasAcceptanceOverHttpAsync();
    }
}

public sealed partial class CanvasCollaborationTests
{
    private async Task<WebApplication> StartCanvasHttpFixtureAsync(FixtureHost host, CanvasCollaborationService service,
        CanvasCollaborationDelivery delivery, CanvasCollaborationWorkspaces workspaceService, CancellationToken token)
    {
        var assembly = typeof(WorkCanvasAppService).Assembly;
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            Args = [], ContentRootPath = host.ContentRootPath, EnvironmentName = "Testing", ApplicationName = assembly.FullName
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
        var auth = new AuthService(db, configuration, host);
        builder.Services.AddSingleton(services => new WorkCanvasAppService(services.GetRequiredService<IHttpContextAccessor>(),
            auth, canvas, service, workspaceService, delivery, new ChatDeliveryService(db, null!),
            new CanvasCollaborationMaterials(db, null!), new CanvasDispatchCapacity(configuration)));
        builder.Services.AddSingleton(services => new CodeDeliveryAppService(db, services.GetRequiredService<IHttpContextAccessor>(),
            auth, new ProjectAccessService(db), null!, delivery));
        var app = builder.Build();
        app.UseInject();
        app.MapControllers();
        try
        {
            await app.StartAsync(token);
            return app;
        }
        catch
        {
            await app.DisposeAsync();
            throw;
        }
    }

    private string CreateCanvasHttpFixtureToken()
    {
        var token = Guid.NewGuid().ToString("N");
        db.Insertable(new AiUserSession
        {
            UserId = owner.Id, TokenHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))),
            ExpiresAt = DateTime.UtcNow.AddMinutes(3)
        }).ExecuteCommand();
        return token;
    }

    private static HttpClient OpenCanvasHttpClient(WebApplication app, string token)
    {
        var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        var client = new HttpClient(new HttpClientHandler { UseProxy = false })
        {
            BaseAddress = new Uri(address), Timeout = TimeSpan.FromSeconds(10),
        };
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private static async Task<T> CanvasPostAsync<T>(HttpClient http, string url, object payload, CancellationToken token)
    {
        using var response = await http.PostAsJsonAsync(url, payload, token);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<T>(cancellationToken: token))!;
    }

    private async Task VerifyLegacyCanvasHttpAsync(HttpClient http, CancellationToken token)
    {
        var first = AddNode("Existing workflow source");
        var next = AddNode("Existing workflow target");
        Link(first, next);
        var route = $"/api/v1/work-canvases/{canvasId}";
        var started = await CanvasPostAsync<WorkflowExecutionDto>(http, $"{route}/nodes/{first.Id}/execution", new { }, token);
        Assert.Equal(first.SessionId, started.SessionId);
        chat.SaveReply(started.SessionId, "legacy workflow saved reply");
        var flow = $"{route}/workflow-runs/{started.RunId}/nodes";
        var downstream = await CanvasPostAsync<HttpWorkflowExecutions>(http, $"{flow}/{first.Id}/complete",
            new CompleteWorkflowRunNodeRequest(), token);
        var execution = Assert.Single(downstream.Executions);
        Assert.Equal(next.SessionId, execution.SessionId);
        Assert.Contains("legacy workflow saved reply", execution.Message);
        await CanvasPostAsync<HttpWorkflowExecutions>(http, $"{flow}/{next.Id}/complete", new CompleteWorkflowRunNodeRequest(), token);
        var history = (await http.GetFromJsonAsync<HttpWorkflowRuns>(route + "/workflow-runs", token))!.Runs;
        Assert.Equal("completed", Assert.Single(history).Status);
        Assert.Empty((await http.GetFromJsonAsync<HttpCanvasRuns>(route + "/collaboration-runs", token))!.Runs);
    }

    private sealed record HttpCanvasRuns(IReadOnlyList<CanvasCollaborationRun> Runs);
    private sealed record HttpCanvasDelivery(CanvasDeliveryReceipt Delivery);
    private sealed record HttpCodeDeliveries([property: JsonPropertyName("change_sets")] IReadOnlyList<CodeChangeSetDto> ChangeSets);
    private sealed record HttpWorkflowExecutions(IReadOnlyList<WorkflowExecutionDto> Executions);
    private sealed record HttpWorkflowRuns(IReadOnlyList<WorkflowRunDto> Runs);
}
