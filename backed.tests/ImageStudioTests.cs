using System;
using System.Diagnostics;
using AiAgent.Backend.Services.Chat;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Reflection;
using System.Text.Json;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Entities.Git;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.ImageStudio;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.OpenApi.Models;
using SqlSugar;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using AiAgent.Backend.Services.Git;
using AiAgent.Backend.Dtos.ImageStudio;
using Microsoft.AspNetCore.DataProtection;
using Xunit;

namespace AiAgent.Backend.Tests;

[Collection("Swagger metadata")]
public sealed class ImageStudioTests
{
    private const string Png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    private sealed class ImageClient : IStudioCodexClient
    {
        public int Calls;
        public Task<byte[]> CreateAsync(DesignImageRequest request, CancellationToken ct)
        {
            Calls++;
            Assert.Equal("codex", request.Provider);
            Assert.Equal("1024x1536", request.Size);
            if (request.Plan != null) return Task.FromResult(PlanBytes(5));
            if (request.Reference != null)
            {
                Assert.True(request.Transparent);
                Assert.Equal("data:image/png;base64," + Png, request.Reference);
            }
            if (request.Prompt == "busy") throw new DesignImageException("Codex 生图额度已用尽");
            return Task.FromResult(Convert.FromBase64String(Png));
        }
    }

    private static byte[] PlanBytes(int count) => JsonSerializer.SerializeToUtf8Bytes(new {
        intent = count == 0 ? "edit" : "generate", summary = "根据独立对象拆分", style = "青色逆光",
        layers = Enumerable.Range(0, count).Select(i => new {
            name = "素材" + i, purpose = "独立编辑", prompt = "绘制素材" + i, transparent = i > 0,
            x = 0, y = 0, w = 100, h = 100
        })
    });

    [Fact]
    public void Studio_plan_adapts_to_content_and_capacity()
    {
        var context = new DesignPlanContext("auto", 12, "", false);
        foreach (var count in new[] { 0, 1, 2, 5, 12 })
            Assert.Equal(count, StudioImagePlan.Parse(PlanBytes(count), context).Layers.Length);
        Assert.Throws<DesignImageException>(() => StudioImagePlan.Parse(PlanBytes(13), context));
        Assert.Throws<DesignImageException>(() => StudioImagePlan.Parse(PlanBytes(0), context with { Mode = "layers" }));
        Assert.Throws<DesignImageException>(() => StudioImagePlan.Parse("not json"u8.ToArray(), context));
        var valid = StudioImagePlan.Parse(PlanBytes(2), context);
        foreach (var bad in new[] { valid.Layers[0] with { W = 80 }, valid.Layers[1] with { W = 101 },
            valid.Layers[1] with { Name = " " }, valid.Layers[1] with { Transparent = false, X = 5, W = 95 } })
        {
            var raw = JsonSerializer.SerializeToUtf8Bytes(valid with { Layers = [bad] });
            Assert.Throws<DesignImageException>(() => StudioImagePlan.Parse(raw, context));
        }
    }

    [Fact]
    public async Task Studio_cli_plan_smoke()
    {
        var output = Environment.GetEnvironmentVariable("AIAGENT_STUDIO_PLAN_SMOKE_OUTPUT");
        if (string.IsNullOrEmpty(output)) return;
        var context = new DesignPlanContext("auto", 200, "空白画布", false);
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(3));
        var command = CodexAgentProviderDriver.ResolveCommand(new ConfigurationBuilder().Build());
        var requests = new[] {
            "画一张竖版城市海报，云海、浮岛城市、飞机、热气球和飘带以后都要能分别拖动，不要字。",
            "把选中文字向左移动十像素，无需新增图片。",
            "只画一片透明背景的枫叶作为贴纸。"
        };
        var plans = new System.Collections.Generic.List<DesignImagePlan>();
        foreach (var prompt in requests)
        {
            var request = new DesignImageRequest(prompt, "1024x1536", false, Plan: context);
            var bytes = await CodexChatService.GenerateStudioImageAsync(command, null, request, deadline.Token);
            plans.Add(StudioImagePlan.Parse(bytes, context));
        }
        await File.WriteAllBytesAsync(output, JsonSerializer.SerializeToUtf8Bytes(plans, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        Assert.True(plans[0].Layers.Length > 3);
        Assert.Equal("edit", plans[1].Intent);
        Assert.Single(plans[2].Layers);
    }

    // Replay a planned text-only material through the real CLI, without uploading an image.
    [Fact]
    public async Task Studio_cli_text_only_asset_smoke()
    {
        var output = Environment.GetEnvironmentVariable("AIAGENT_STUDIO_ASSET_OUTPUT");
        if (string.IsNullOrEmpty(output)) return;
        var plans = JsonSerializer.Deserialize<DesignImagePlan[]>(
            await File.ReadAllBytesAsync(Environment.GetEnvironmentVariable("AIAGENT_STUDIO_PLAN_PATH")!),
            new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        var plan = plans.Single(p => p.Layers.Length == 1);
        var part = plan.Layers.Single();
        var request = new DesignImageRequest(part.Prompt + "\n共同画风：" + plan.Style, "1024x1024", part.Transparent);
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(4));
        var bytes = await CodexChatService.GenerateStudioImageAsync(
            CodexAgentProviderDriver.ResolveCommand(new ConfigurationBuilder().Build()), null, request, deadline.Token);
        Assert.Equal(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }, bytes.Take(8));
        await using var dest = new FileStream(output, FileMode.CreateNew, FileAccess.Write);
        await dest.WriteAsync(bytes);
    }

    [Fact]
    public void Studio_image_protocol_only_accepts_completed_embedded_results()
    {
        var item = JsonSerializer.SerializeToElement(new { status = "completed", result = Png });
        Assert.Equal(Convert.FromBase64String(Png), CodexChatService.ReadStudioPng(item));
        foreach (var invalid in new object[] {
            new { status = "completed", savedPath = "untrusted.png" },
            new { status = "completed", result = "https://invalid.example" },
            new { status = "failed", result = Png },
            new { failure = new { type = "usageLimitExceeded" } },
        })
            Assert.Throws<DesignImageException>(() => CodexChatService.ReadStudioPng(JsonSerializer.SerializeToElement(invalid)));
    }

    // Explicit opt-in only. The normal suite never contacts a provider.
    [Fact]
    public async Task Studio_real_cli_image_smoke()
    {
        var output = Environment.GetEnvironmentVariable("AIAGENT_STUDIO_CLI_SMOKE_OUTPUT");
        if (string.IsNullOrEmpty(output)) return;
        var reference = Environment.GetEnvironmentVariable("AIAGENT_STUDIO_CLI_SMOKE_REFERENCE");
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(4));
        var input = new DesignImageRequest("画一架与参考图相同方向的蓝白色航空客机，机尾为青蓝渐变，机头朝左上，商务广告写实摄影，完整机身。仅保留飞机，透明背景，不要文字。", "1536x1024", true,
            reference == null ? null : "data:image/png;base64," + Convert.ToBase64String(await File.ReadAllBytesAsync(reference)));
        var bytes = await CodexChatService.GenerateStudioImageAsync(
            CodexAgentProviderDriver.ResolveCommand(new ConfigurationBuilder().Build()), null, input, deadline.Token);
        Assert.Equal(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }, bytes.Take(8));
        await using var dest = new FileStream(output, FileMode.CreateNew, FileAccess.Write);
        await dest.WriteAsync(bytes);
    }

    private static async Task HttpRoundTrip(string root, string head)
    {
        using var fixture=new ChatGoalTests.Fixture();
        var db=fixture.Db;
        db.CodeFirst.InitTables(typeof(AiCodeProject),typeof(AiCodeRepository),typeof(AiUserCodeProject),typeof(AiGitAccount));
        var project=db.Insertable(new AiCodeProject {DisplayName="设计"}).ExecuteReturnBigIdentity();
        var repo=db.Insertable(new AiCodeRepository {ProjectId=project,DisplayName="示例",Name="demo",RootPath=root}).ExecuteReturnBigIdentity();
        db.Insertable(new AiUserCodeProject {UserId="reader",CodeProjectId=project}).ExecuteCommand();
        var assembly=typeof(ImageStudioAppService).Assembly;
        var builder=WebApplication.CreateBuilder(new WebApplicationOptions{Args=[],ContentRootPath=fixture.Root,EnvironmentName="Testing",ApplicationName=assembly.FullName});
        builder.Configuration.Sources.Clear();
        builder.Configuration.AddInMemoryCollection();
        builder.Inject();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddControllers().AddApplicationPart(assembly).AddDynamicApiControllers().AddControllersAsServices();
        builder.Services.AddSwaggerGen(o=>o.SwaggerDoc("v1",new OpenApiInfo{Title="Backend",Version="v1"}));
        builder.Services.AddHttpContextAccessor();
        var handler = new ImageClient();
        builder.Services.AddSingleton<IStudioCodexClient>(handler);
        builder.Services.AddSingleton<DesignImageGenerator>();
        builder.Services.AddSingleton<IDataProtectionProvider,EphemeralDataProtectionProvider>();
        builder.Services.AddSingleton<ISqlSugarClient>(db);
        builder.Services.AddSingleton(DispatchProxy.Create<IAuthService,FeedbackHttpTests.TestAuth>());
        builder.Services.AddSingleton<IProjectAccessService,ProjectAccessService>();
        builder.Services.AddSingleton(sp=>new CodeRepositoryGitService(db,new GitWorkspaceService(),sp.GetRequiredService<IHttpContextAccessor>(),
            sp.GetRequiredService<IAuthService>(),sp.GetRequiredService<IDataProtectionProvider>(),null!,sp.GetRequiredService<ILogger<CodeRepositoryGitService>>()));
        await using var app=builder.Build();
        app.UseInject();app.MapControllers();await app.StartAsync();
        var url=app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        using var client=new HttpClient(new HttpClientHandler{UseProxy=false}){BaseAddress=new Uri(url)};
        var route=$"/api/v1/image-studio/{project}/{repo}/";
        async Task<HttpResponseMessage> Send(string user,string op)
        {
            using var req=new HttpRequestMessage(HttpMethod.Post,route+op){Content=JsonContent.Create(new {branch="main",directory=""})};
            req.Headers.Add("X-Test-User",user);
            return await client.SendAsync(req);
        }
        Assert.Equal(HttpStatusCode.Forbidden,(await Send("unknown","tree")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,(await Send("reader","commit")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden,(await Send("reader","push")).StatusCode);
        using var response=await Send("reader","tree");
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
        var body=await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(head,body.GetProperty("head").GetString());
        Assert.Empty(body.GetProperty("entries").EnumerateArray());
        async Task<HttpResponseMessage> Generate(string user, string? reference = null, string prompt = "蓝色城市", string provider = "codex")
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/image-studio/{project}/generate-cli")
            {
                Content = JsonContent.Create(new { prompt, provider, size = "1024x1536", transparent = reference != null, reference })
            };
            req.Headers.Add("X-Test-User", user);
            return await client.SendAsync(req);
        }
        Assert.Equal(HttpStatusCode.Forbidden, (await Generate("unknown")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Generate("reader", "https://invalid/")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Generate("reader", provider: "api")).StatusCode);
        Assert.Equal(0, handler.Calls);
        foreach (var reference in new string?[] { null, "data:image/png;base64," + Png })
        {
            using var result = await Generate("reader", reference);
            Assert.True(result.IsSuccessStatusCode, result.StatusCode.ToString());
            Assert.Equal("image/png", result.Content.Headers.ContentType!.MediaType);
            Assert.Equal(Convert.FromBase64String(Png), await result.Content.ReadAsByteArrayAsync());
        }
        using var error = await Generate("reader", prompt: "busy");
        Assert.Equal(HttpStatusCode.BadRequest, error.StatusCode);
        Assert.Contains("Codex", await error.Content.ReadAsStringAsync());
        Assert.Equal(3, handler.Calls);
        using var plan = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/image-studio/{project}/plan-cli")
        {
            Content = JsonContent.Create(new DesignImageRequest("城市海报", "1024x1536", false,
                Plan: new DesignPlanContext("auto", 10, "空白", false)))
        };
        plan.Headers.Add("X-Test-User", "reader");
        using var planned = await client.SendAsync(plan);
        Assert.Equal(HttpStatusCode.OK, planned.StatusCode);
        using var planResult = JsonDocument.Parse(await planned.Content.ReadAsByteArrayAsync());
        Assert.Equal("generate", planResult.RootElement.GetProperty("intent").GetString());
        var layers = planResult.RootElement.GetProperty("layers");
        Assert.Equal(5, layers.GetArrayLength());
        Assert.True(layers[1].GetProperty("transparent").GetBoolean());
        Assert.Equal(100, layers[0].GetProperty("w").GetDouble());
        Assert.Equal(4, handler.Calls);
    }
    [Fact]
    public async Task OnlyReviewedArtworkReachesRemote()
    {
        var dir = Path.Combine(Path.GetTempPath(), "kunbuddy-studio-test-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        var root=Directory.CreateDirectory(Path.Combine(dir,"work")).FullName;
        var remote=Path.Combine(dir,"remote.git");
        async Task<string> Git(params string[] args)
        {
            var si=new ProcessStartInfo("git"){WorkingDirectory=root,UseShellExecute=false,RedirectStandardOutput=true,StandardOutputEncoding=Encoding.UTF8,RedirectStandardError=true};
            foreach(var a in args)si.ArgumentList.Add(a);
            using var p=Process.Start(si)!;
            var result=await p.StandardOutput.ReadToEndAsync();
            var error=await p.StandardError.ReadToEndAsync();
            await p.WaitForExitAsync();
            Assert.True(p.ExitCode==0,error);
            return result.Trim();
        }
        try
        {
            await Git("init","--bare",remote);
            await Git("init","-b","main");
            await Git("-c","user.name=test","-c","user.email=test@example.com","commit","--allow-empty","-m","base");
            await Git("remote","add","origin",remote);await Git("push","origin","main");
            await File.WriteAllTextAsync(Path.Combine(root,"other.cs"),"keep");await Git("add","other.cs");
            await File.WriteAllTextAsync(Path.Combine(root,"draft.cs"),"not included");
            var before=await Git("status","--porcelain");
            var svc=new GitWorkspaceService();
            var protector=new EphemeralDataProtectionProvider().CreateProtector("test");
            Task<object> Act(string op,DesignRequest request,string who="user")=>svc.DesignAsync("repo",root,who,"设计师",op,request,protector,CancellationToken.None);
            var snapshot=(DesignSnapshot)await Act("tree",new("main"));
            await HttpRoundTrip(root,snapshot.Head);
            var path="docs/design/首页.kbdesign.json";
            var data=Convert.ToBase64String(Encoding.UTF8.GetBytes("{\"version\":1,\"layers\":[],\"width\":100,\"height\":100}"));
            var req=new DesignRequest("main","docs/design",snapshot.Head,Target:"design/test",Message:"交付",Files:[new(path,data)]);
            foreach(var bad in new[]{"other.cs","outside.png","docs/design/../x.png","docs/design/.git/a.png","docs/design/image.png","docs/design/x.cs"})
                await Assert.ThrowsAsync<InvalidOperationException>(()=>Act("commit",req with {Files=[new(bad,data)]}));
            var commit=(DesignCommit)await Act("commit",req);
            Assert.Equal("",await Git("ls-remote","origin","refs/heads/design/test"));
            var push=req with {Ticket=commit.Ticket};
            await Assert.ThrowsAsync<InvalidOperationException>(()=>Act("push",push,"other"));
            await Assert.ThrowsAsync<InvalidOperationException>(()=>Act("push",push with {Target="main"}));
            for(var i=0;i<2;i++) Assert.True(((DesignCommit)await Act("push",push)).Pushed);
            Assert.Equal(path,await Git("-c","core.quotePath=false","ls-tree","-r","--name-only","origin/design/test"));
            var tree=(DesignSnapshot)await Act("tree",new("design/test","docs/design"));
            Assert.Equal("首页.kbdesign.json",Assert.Single(tree.Entries).Name);
            var blob=(DesignBlob)await Act("file",new("design/test",Head:tree.Head,Path:path));
            Assert.Equal(data,blob.Content);
            Assert.Equal(snapshot.Head,await Git("rev-parse","HEAD"));
            Assert.Equal(before,await Git("status","--porcelain"));
            Assert.False(Directory.Exists(Path.Combine(root,"docs")));
            await Git("switch","-c","design/test","origin/design/test");
            var watch=new DesignRequest("design/test",Head:tree.Head,Path:path);
            var first=(DesignBlob)await Act("watch",watch);
            Assert.Equal(data,first.Content);
            Assert.Empty(((DesignBlob)await Act("watch",watch with {Stamp=first.Hash})).Content);
            Assert.Empty(((DesignBlob)await Act("watch",watch with {Branch="main"})).Content);
            await File.WriteAllTextAsync(Path.Combine(root,path),"{\"version\":1,\"layers\":[],\"width\":1024,\"height\":200}");
            var changed=(DesignBlob)await Act("watch",watch with {Stamp=first.Hash});
            Assert.NotEmpty(changed.Content);
            Assert.NotEqual(data,changed.Content);
            await Assert.ThrowsAsync<InvalidOperationException>(()=>Act("watch",watch with {Path="../test.png"}));
            var newer=await Act("commit",watch with {Files=[new(path,changed.Content)],Target="design/test",Message="update"});
            await Git("-c","user.name=test","-c","user.email=test@example.com","commit","--allow-empty","-m","competing change");
            await Git("push","origin","design/test");
            await Assert.ThrowsAsync<InvalidOperationException>(()=>Act("push",watch with {Ticket=((DesignCommit)newer).Ticket,Target="design/test"}));
        }
        finally
        {
            foreach(var file in Directory.EnumerateFiles(dir,"*",SearchOption.AllDirectories))
                File.SetAttributes(file,FileAttributes.Normal);
            Directory.Delete(dir,true);
        }
    }
}
