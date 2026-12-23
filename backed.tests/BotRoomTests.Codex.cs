using System.IO;
using System.Text.Json;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Bots;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Agentic;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace AiAgent.Backend.Tests;

public sealed partial class BotRoomTests
{
    [Fact]
    public void Codex_profile_bot_executes_ephemerally_without_changing_ordinary_exec()
    {
        var profile = new CodexResolvedModel(new("fixture", "Test", "", "fixture", "demo", false, false), null);
        var bot = CodexChatService.CreateExecStartInfo("codex", "project", profile, "read-only", null, [], ephemeral: true);
        Assert.Contains("--ephemeral", bot.ArgumentList);
        Assert.Contains("read-only", bot.ArgumentList);
        Assert.DoesNotContain("resume", bot.ArgumentList);
        var ordinary = CodexChatService.CreateExecStartInfo("codex", "project", profile, "read-only", "thread", []);
        Assert.DoesNotContain("--ephemeral", ordinary.ArgumentList);
        Assert.Contains("resume", ordinary.ArgumentList);
        Assert.False(JsonSerializer.Deserialize<ChatCompleteRequest>("""{"IsBotTurn":true}""")!.IsBotTurn);
    }

    // Opt-in: exercise the installed CLI and real app-server protocol against a local Responses fixture.
    [Fact]
    public async Task Codex_cli_round_trip()
    {
        if (Environment.GetEnvironmentVariable("AIAGENT_BOT_TEST_CLI") != "1") return;
        var root = Directory.CreateTempSubdirectory("aiagent-bot-cli-");
        try
        {
            var home = root.CreateSubdirectory("home");
            var project = root.CreateSubdirectory("project");
            var marker = "PROJECT_GUIDE_" + Key();
            await File.WriteAllTextAsync(Path.Combine(project.FullName, "AGENTS.md"), marker);
            var customerReadProject = false;
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = root.FullName });
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            await using var server = builder.Build();
            var received = new TaskCompletionSource<(string Model, string Effort, bool HasQuestion)>();
            server.MapPost("/v1/responses", async (HttpContext context) =>
            {
                using var input = await JsonDocument.ParseAsync(context.Request.Body);
                var request = input.RootElement;
                if (request.GetProperty("input").ToString().Contains("CUSTOMER_CHECK", StringComparison.Ordinal))
                    customerReadProject = request.ToString().Contains(marker, StringComparison.Ordinal);
                received.TrySetResult((request.GetProperty("model").GetString()!, request.GetProperty("reasoning").GetProperty("effort").GetString()!,
                    request.GetProperty("input").ToString().Contains("BOT_HELLO", StringComparison.Ordinal)));
                context.Response.ContentType = "text/event-stream";
                var answer = new { type = "message", id = "msg_1", role = "assistant", status = "completed",
                    content = new[] { new { type = "output_text", text = "BOT_ACK", annotations = Array.Empty<string>() } } };
                async Task Emit(object data) => await context.Response.WriteAsync($"data: {JsonSerializer.Serialize(data)}\n\n");
                await Emit(new { type = "response.created", response = new { id = "resp_1", status = "in_progress", output = Array.Empty<object>() } });
                await Emit(new { type = "response.output_item.added", output_index = 0, item = new { type = "message", id = "msg_1", role = "assistant", content = Array.Empty<object>() } });
                await Emit(new { type = "response.output_text.delta", output_index = 0, item_id = "msg_1", content_index = 0, delta = "BOT_ACK" });
                await Emit(new { type = "response.output_item.done", output_index = 0, item = answer });
                await Emit(new { type = "response.completed", response = new { id = "resp_1", status = "completed", output = new[] { answer } } });
            });
            await server.StartAsync();
            await File.WriteAllTextAsync(Path.Combine(home.FullName, "config.toml"), $"""
model_provider = "fixture"
check_for_update_on_startup = false
[model_providers.fixture]
name = "Bot test"
base_url = "{server.Urls.Single()}/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
""");
            var launcher = Path.Combine(root.FullName, OperatingSystem.IsWindows() ? "fixture.cmd" : "fixture.sh");
            await File.WriteAllTextAsync(launcher, OperatingSystem.IsWindows()
                ? "@echo off\r\nset \"CODEX_HOME=%~dp0home\"\r\nset \"OPENAI_API_KEY=\"\r\nset \"CODEX_API_KEY=\"\r\ncall codex.cmd %*\r\n"
                : "#!/bin/sh\nunset OPENAI_API_KEY CODEX_API_KEY\nexport CODEX_HOME=\"$(dirname \"$0\")/home\"\nexec codex \"$@\"\n");
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(launcher, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Codex:Command"] = launcher }).Build();
            var policy = new CodexModelPolicyService(db);
            using var cli = new CodexChatService(db, config, policy, new NoOcr());
            var environments = new AgentProviderEnvironmentService(config, new AgentProviderRegistry([new CodexAgentProviderDriver(config, () => cli)]));
            var runtime = new BotService(db, new ProjectAccessService(db), provider, provider, NullLogger<BotService>.Instance, policy, cli, environments);
            var dir = project.FullName;
            db.Updateable<AiCodeProject>().SetColumns(x => x.RootPath == dir).Where(x => x.Id == 1).ExecuteCommand();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(35));
            var models = await runtime.ModelCatalogAsync(timeout.Token);
            Assert.Null(models.CodexUnavailable);
            var bot = runtime.Create(user, new(Key(), 1, "调查员", "bug-v1", "codex:gpt-6.2-sol", null, null, "medium"));
            runtime.Send(user, bot.Id, new(Key(), "BOT_HELLO"));
            await runtime.Execute(runtime.Claim()!, timeout.Token);
            var reply = runtime.Detail(user, bot.Id).Messages.Last();
            Assert.True(received.Task.IsCompletedSuccessfully, reply.Body);
            Assert.Equal(("gpt-6.2-sol", "medium", true), await received.Task);
            Assert.Equal("BOT_ACK", reply.Body);
            AddCustomer();
            var group = runtime.Create(user, new(Key(), 1, "客户群", "group", null, null, [bot.Id], People: [customer.Id]));
            runtime.Send(customer, group.Id, new(Key(), "@调查员 CUSTOMER_CHECK", group.Revision, [bot.Id]));
            await runtime.Execute(runtime.Claim()!, timeout.Token);
            var answer = runtime.Detail(customer, group.Id).Messages.Last();
            Assert.Equal("BOT_ACK", answer.Body);
            Assert.True(customerReadProject, "The customer group turn must include the guide from the registered project directory.");
            Assert.Contains(answer.Trace, step => step.Contains("正在生成回答"));
            Assert.Equal("gpt-6.2-sol", answer.Run!.Model);
            Assert.Equal("medium", answer.Run.Effort);
            Assert.True(answer.Run.Codex && answer.Run.ElapsedMs > 0);
            Assert.Contains(reply.Trace, step => step.Contains("正在生成回答"));
            Assert.Equal("completed", reply.State);
            Assert.Empty(provider.Inputs);
            await server.StopAsync();
        }
        finally
        {
            for (var attempt = 0; ; attempt++)
            {
                try { root.Delete(true); break; }
                // On Windows the CLI's children can hold CODEX_HOME briefly after the launcher exits.
                catch (IOException) when (attempt < 12) { await Task.Delay(Math.Min(1000, 100 * (attempt + 1))); }
            }
        }
    }

    private sealed class NoOcr : IImageOcrService
    {
        public Task<List<ChatImageOcrResult>> ExtractAsync(IEnumerable<string> paths, AgentStreamEventHandler? onEvent, CancellationToken ct) => throw new NotSupportedException();
        public Task<ImageOcrDiagnosticDto> DiagnoseAsync(string? path, CancellationToken ct) => throw new NotSupportedException();
    }
}
