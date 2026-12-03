using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Reflection;
using System.Text;
using AiAgent.Backend.Dtos.Feedback;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Feedback;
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
public sealed class FeedbackHttpTests
{
    [Fact]
    public async Task AuthenticatedBoardPublishesSummaryAndProtectsDetailsAttachmentsAndTriage()
    {
        var root = Directory.CreateTempSubdirectory("aiagent-feedback-");
        try
        {
            var assembly = typeof(FeedbackAppService).Assembly;
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions
            {
                Args = [], ContentRootPath = root.FullName, EnvironmentName = "Testing", ApplicationName = assembly.FullName
            });
            builder.Configuration.Sources.Clear();
            builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["DataPath"] = root.FullName });
            builder.Inject();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            builder.Services.AddControllers().AddApplicationPart(assembly).AddDynamicApiControllers().AddControllersAsServices();
            builder.Services.AddSwaggerGen(options =>
            {
                options.SwaggerDoc("Settings", new OpenApiInfo { Title = "Settings", Version = "Settings" });
                options.SwaggerDoc("v1", new OpenApiInfo { Title = "Backend", Version = "v1" });
            });
            builder.Services.AddHttpContextAccessor();
            builder.Services.AddSingleton(DispatchProxy.Create<IAuthService, TestAuth>());
            builder.Services.AddSingleton<FeedbackStore>();
            await using var app = builder.Build();
            app.UseInject();
            app.MapControllers();
            await app.StartAsync();
            using var http = new HttpClient(new HttpClientHandler { UseProxy = false })
            {
                BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single())
            };
            const string route = "/api/v1/feedback";
            using var unauthenticated = await http.GetAsync(route);
            Assert.Equal(HttpStatusCode.Unauthorized, unauthenticated.StatusCode);

            SetUser(http, "alice");
            using var rejected = await Submit(http, route, includeInvalidFile: true);
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            Assert.Empty((await http.GetFromJsonAsync<FeedbackPage>(route))!.Items);
            using var creation = await Submit(http, route);
            Assert.Equal(HttpStatusCode.OK, creation.StatusCode);
            var ticket = (await creation.Content.ReadFromJsonAsync<FeedbackDetail>())!;
            Assert.Equal("pending", ticket.Summary.Status);
            Assert.True(ticket.Summary.IsMine);
            Assert.False(ticket.CanManage);
            var detailRoute = $"{route}/{ticket.Summary.Id}";
            var imageRoute = $"{detailRoute}/attachments/{ticket.Attachments[1].Id}";
            using var preview = await http.GetAsync(imageRoute + "?preview=true");
            Assert.Equal("image/png", preview.Content.Headers.ContentType?.MediaType);
            using var download = await http.GetAsync($"{detailRoute}/attachments/{ticket.Attachments[0].Id}?preview=true");
            Assert.Equal("attachment", download.Content.Headers.ContentDisposition?.DispositionType);
            Assert.Equal("# 私有附件", await download.Content.ReadAsStringAsync());

            SetUser(http, "bob");
            var publicBoard = await http.GetStringAsync(route);
            Assert.Contains("公开标题", System.Text.Json.JsonSerializer.Deserialize<FeedbackPage>(publicBoard)!.Items.Single().Title);
            Assert.DoesNotContain("description", publicBoard);
            Assert.DoesNotContain("attachment", publicBoard);
            Assert.False((await http.GetFromJsonAsync<FeedbackPage>(route))!.Items.Single().CanViewDetails);
            Assert.Empty((await http.GetFromJsonAsync<FeedbackPage>(route + "?mine=true"))!.Items);
            using var forbiddenDetail = await http.GetAsync(detailRoute);
            using var forbiddenFile = await http.GetAsync(imageRoute + "?preview=true");
            Assert.Equal(HttpStatusCode.NotFound, forbiddenDetail.StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, forbiddenFile.StatusCode);

            var update = new UpdateFeedbackRequest("resolved", "已纳入后续优化", ticket.Version);
            SetUser(http, "other-admin");
            using var forbiddenUpdate = await http.PutAsJsonAsync(detailRoute + "/status", update);
            Assert.Equal(HttpStatusCode.Forbidden, forbiddenUpdate.StatusCode);
            SetUser(http, "superadmin");
            Assert.True((await http.GetFromJsonAsync<FeedbackDetail>(detailRoute))!.CanManage);
            using var adminPreview = await http.GetAsync(imageRoute + "?preview=true");
            Assert.Equal(HttpStatusCode.OK, adminPreview.StatusCode);
            using var saved = await http.PutAsJsonAsync(detailRoute + "/status", update);
            Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
            using var stale = await http.PutAsJsonAsync(detailRoute + "/status", update);
            Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
            var resolved = (await saved.Content.ReadFromJsonAsync<FeedbackDetail>())!;
            using var closed = await http.PutAsJsonAsync(detailRoute + "/status", new UpdateFeedbackRequest("closed", update.Resolution, resolved.Version));
            Assert.Equal(HttpStatusCode.OK, closed.StatusCode);
            SetUser(http, "alice");
            Assert.Equal(update.Resolution, (await http.GetFromJsonAsync<FeedbackDetail>(detailRoute))!.Resolution);
            Assert.Single((await http.GetFromJsonAsync<FeedbackPage>(route + "?status=closed&mine=true"))!.Items);
            Assert.Empty((await http.GetFromJsonAsync<FeedbackPage>(route + "?status=pending"))!.Items);
            await app.StopAsync();
        }
        finally { root.Delete(recursive: true); }
    }

    private static void SetUser(HttpClient http, string user)
    {
        http.DefaultRequestHeaders.Remove("X-Test-User");
        http.DefaultRequestHeaders.Add("X-Test-User", user);
    }

    private static async Task<HttpResponseMessage> Submit(HttpClient http, string route, bool includeInvalidFile = false)
    {
        using var body = new MultipartFormDataContent();
        body.Add(new StringContent("公开标题"), "title");
        body.Add(new StringContent("feature"), "category");
        body.Add(new StringContent("私有描述"), "description");
        body.Add(new ByteArrayContent(Encoding.UTF8.GetBytes("# 私有附件")), "files", "notes.md");
        body.Add(new ByteArrayContent(Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHfcAAAAASUVORK5CYII=")), "files", "screen.png");
        if (includeInvalidFile) body.Add(new ByteArrayContent([1, 2, 3]), "files", "bad.png");
        return await http.PostAsync(route, body);
    }

    public class TestAuth : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name != nameof(IAuthService.TryGetCurrentUserAsync)) throw new NotSupportedException();
            var name = ((HttpContext)args![0]!).Request.Headers["X-Test-User"].ToString();
            return Task.FromResult<AuthenticatedUser?>(name.Length == 0 ? null :
                new AuthenticatedUser(name, name, name is "superadmin" or "other-admin" ? "admin" : "user"));
        }
    }
}
