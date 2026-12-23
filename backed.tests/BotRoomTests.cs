using System.IO;
using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Settings;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Agentic;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Entities.Task;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Models.Settings;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Bots;
using AiAgent.Backend.Services.Chat.Llm;
using AiAgent.Backend.Services.Settings;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;

namespace AiAgent.Backend.Tests;

public sealed partial class BotRoomTests : IDisposable
{
    private readonly string path = Path.Combine(Path.GetTempPath(), $"bots-{Guid.NewGuid():N}.db");
    private readonly SqlSugarScope db;
    private readonly BotService bots;
    private readonly Fixture provider = new();
    private readonly AuthenticatedUser user = new("owner", "fixture", "admin");
    private readonly AuthenticatedUser other = new("other", "second", "admin");
    private static string Key() => Guid.NewGuid().ToString("N");

    public BotRoomTests()
    {
        db = new(new ConnectionConfig { DbType = DbType.Sqlite, ConnectionString = $"Data Source={path};Pooling=False",
            InitKeyType = InitKeyType.Attribute, IsAutoCloseConnection = true,
            ConfigureExternalServices = new() { EntityService = (_, c) =>
            {
                if (c.DataType == "nvarchar(max)") c.DataType = "text";
                if (c.IsIdentity) c.DataType = "INTEGER";
            } } });
        db.CodeFirst.InitTables(typeof(AiSettingSnapshot), typeof(AiUser), typeof(AiCodeProject), typeof(AiProjectTask), typeof(AiCodeChangeSet),
            typeof(AiChatCommand), typeof(AiChatSession), typeof(AiUserCodeProject), typeof(AiChatDelivery),
            typeof(AiBotRoom), typeof(AiBotEntry), typeof(AiBotRevision), typeof(AiBotPatrol));
        db.Insertable(new AiUser { Id = user.Id, Username = user.Username, Role = user.Role }).ExecuteCommand();
        db.Insertable(new AiCodeProject { DisplayName = "德民", Name = "fixture" }).ExecuteCommand();
        db.Insertable(new AiCodeProject { DisplayName = "其他项目", Name = "second" }).ExecuteCommand();
        bots = new(db, new ProjectAccessService(db), provider, provider, NullLogger<BotService>.Instance,
            new CodexModelPolicyService(db), provider, provider);
    }

    private string Create(string name, long project = 1) =>
        bots.Create(user, new(Key(), project, name, "investigate-v1", "model", null, null)).Id;
    private string Group(string a, string b) => bots.Create(user, new(Key(), 1, "工作组", "group", null, null, [a, b])).Id;

    [Fact]
    public async Task Files_isolate_members_and_freeze_before_delivery()
    {
        var a = Create("Alpha");
        var b = Create("Beta");
        var group = Group(a, b);
        var file = bots.Detail(user, a).Files.Single(f => f.FileName == "MEMORY.md");
        var saved = bots.Save(user, a, new(file.FileName, file.Version, "ONLY_ALPHA"));
        Assert.Equal(409, Assert.Throws<BotError>(() => bots.Save(user, a, new(file.FileName, file.Version, "overwrite"))).Status);
        Assert.Equal(2, bots.History(user, a, file.FileName).Length);
        Assert.Throws<BotError>(() => bots.Save(user, a, new("../MEMORY.md", file.Version, "bad")));
        bots.Send(user, a, new(Key(), "PRIVATE"));
        await bots.Execute(bots.Claim()!, default);
        var request = new BotSend(Key(), "@everyone check");
        Assert.Equal(bots.Send(user, group, request), bots.Send(user, group, request));
        Assert.Throws<BotError>(() => bots.Send(user, group, request with { Body = "changed" }));
        bots.Save(user, a, new(file.FileName, saved.Version, "NEW_MEMORY"));
        var first = bots.Claim()!;
        var second = bots.Claim()!;
        Assert.Equal(a, first.BotId);
        Assert.Equal(b, second.BotId);
        Assert.Null(bots.Claim());
        await bots.Execute(first, default);
        await bots.Execute(second, default);
        Assert.Contains("ONLY_ALPHA", provider.Inputs[1]);
        Assert.DoesNotContain("NEW_MEMORY", provider.Inputs[1]);
        Assert.DoesNotContain("PRIVATE", provider.Inputs[1]);
        Assert.DoesNotContain("ONLY_ALPHA", provider.Inputs[2]);
        var detail = bots.Detail(user, group);
        Assert.Equal(3, detail.Messages.Length);
        Assert.Equal(2, detail.Messages.Count(m => m.State == "completed" && m.Body == "ok"));
        Assert.Empty(detail.Files);
    }

    [Fact]
    public void Group_audience_queue_order_stop_recovery_and_retry()
    {
        var a = Create("维护者");
        var group = Group(a, Create("Beta"));
        bots.Send(user, group, new(Key(), "群公告"));
        bots.Send(user, group, new(Key(), "“@everyone” 示例\n> @Beta\nfixture@example.com"));
        Assert.Null(bots.Claim());
        bots.Send(user, group, new(Key(), "@维护者 核对"));
        bots.Send(user, group, new(Key(), "@维护者 再看"));
        var turn = bots.Claim()!;
        Assert.Equal(a, turn.BotId);
        Assert.Null(bots.Claim());
        bots.Recover();
        Assert.Contains(bots.Detail(user, group).Messages, m => m.State == "uncertain");
        bots.Control(user, group, turn.Id, true);
        bots.Control(user, group, turn.Id, true);
        var detail = bots.Detail(user, group);
        Assert.Single(detail.Messages, m => m.RetryOf == turn.Id);
        bots.Control(user, group, detail.Messages.Last().Id, false);
        Assert.Equal("stopped", bots.Detail(user, group).Messages.Last().State);
        Assert.True(bots.Claim()!.Id > turn.Id);
        Assert.Null(bots.Claim());
    }

    [Fact]
    public async Task Patrol_uses_only_current_owner_project_and_live_tasks_without_sending()
    {
        var a = Create("助手");
        foreach (var (owner, project, status) in new[] { ("other", 1, "todo"), ("owner", 2, "todo"), ("owner", 1, "done") })
            db.Insertable(new AiProjectTask { UserId = owner, CodeProjectId = project, Title = "excluded", Status = status }).ExecuteCommand();
        bots.Patrol(user, a);
        Assert.Null(bots.Detail(user, a).Suggestion);
        db.Insertable(new AiProjectTask { UserId = user.Id, CodeProjectId = 1, Title = "核对报工", Status = "in_review" }).ExecuteCommand();
        bots.Patrol(user, a);
        var detail = bots.Detail(user, a);
        Assert.Empty(detail.Messages);
        Assert.Contains("核对报工", detail.Suggestion!.Draft);
        Assert.Empty(provider.Inputs);
        bots.Send(user, a, new(Key(), detail.Suggestion.Draft));
        await bots.Execute(bots.Claim()!, default);
        bots.Dismiss(user, a, detail.Suggestion.Key);
        Assert.Null(bots.Detail(user, a).Suggestion);
        Assert.Single(provider.Inputs);
    }

    [Fact]
    public async Task Stopping_one_running_member_keeps_other_members_available()
    {
        var group = Group(Create("甲"), Create("乙"));
        bots.Send(user, group, new(Key(), "@everyone 评审"));
        var first = bots.Claim()!;
        var second = bots.Claim()!;
        provider.PauseNext = true;
        var pending = bots.Execute(first, default);
        Assert.False(pending.IsCompleted);
        bots.Control(user, group, first.Id, false);
        await pending.WaitAsync(TimeSpan.FromSeconds(5));
        await bots.Execute(second, default);
        var messages = bots.Detail(user, group).Messages;
        Assert.Equal("stopped", messages.Single(m => m.Id == first.Id).State);
        Assert.Equal("completed", messages.Single(m => m.Id == second.Id).State);
    }

    [Fact]
    public async Task Permission_revocation_blocks_queued_work_and_other_accounts()
    {
        var a = Create("维护者");
        Assert.Throws<BotError>(() => Group(a, Create("跨项目", 2)));
        Assert.Throws<BotError>(() => bots.Detail(other, a));
        Assert.Throws<BotError>(() => bots.Patrol(other, a));
        Assert.Throws<BotError>(() => bots.Send(other, a, new(Key(), "bad")));
        bots.Send(user, a, new(Key(), "hello"));
        db.Updateable<AiCodeProject>().SetColumns(x => x.IsDeleted == true).Where(x => x.Id == 1).ExecuteCommand();
        Assert.Throws<BotError>(() => bots.Detail(user, a));
        await bots.Execute(bots.Claim()!, default);
        Assert.Empty(provider.Inputs);
        Assert.Equal("failed", db.Queryable<AiBotEntry>().First(x => x.BotId == a).State);
    }

    public void Dispose() { db.Dispose(); File.Delete(path); }

    [Fact]
    public async Task Codex_and_llm_keep_separate_room_context_and_snapshot_each_turn()
    {
        var catalog = await bots.ModelCatalogAsync(default);
        var model = catalog.Models.Single(m => m.Id == "codex:gpt-6.2-sol");
        Assert.Contains("high", model.Efforts!);
        Assert.DoesNotContain("none", model.Efforts!);
        var a = bots.Create(user, new(Key(), 1, "调查员", "bug-v1", model.Id, null, null, "high")).Id;
        var group = Group(a, Create("维护者"));
        bots.Send(user, a, new(Key(), "PRIVATE"));
        bots.Send(user, group, new(Key(), "@everyone 核对"));
        Assert.Throws<BotError>(() => bots.SetModel(other, a, new("model", null)));
        Assert.Throws<BotError>(() => bots.SetModel(user, group, new("model", null)));
        Assert.Throws<BotError>(() => bots.SetModel(user, a, new(model.Id, "none")));
        Assert.Throws<BotError>(() => bots.SetModel(user, a, new("codex:unknown", null)));
        bots.SetModel(user, a, new("model", null));
        bots.Send(user, a, new(Key(), "使用新模型"));
        while (bots.Claim() is { } turn) await bots.Execute(turn, default);
        Assert.Equal(2, provider.CodexRequests.Count);
        Assert.Equal(4, provider.Inputs.Count);
        var first = provider.CodexRequests[0];
        Assert.True(first.IsBotTurn);
        Assert.Equal("read-only", first.CodexSandboxMode);
        Assert.Equal("high", first.CodexReasoningEffort);
        Assert.Equal("gpt-6.2-sol", first.CodexModelId);
        Assert.Equal(user.Id, first.RuntimeUserId);
        Assert.Equal(1L, first.CodeProjectId);
        Assert.Null(first.MaintenanceWorkspacePath);
        Assert.Contains("复现步骤", first.Message);
        Assert.NotEqual(first.ClientRuntimeId, provider.CodexRequests[1].ClientRuntimeId);
        Assert.DoesNotContain("PRIVATE", provider.CodexRequests[1].Message);
        Assert.Equal("model", bots.Detail(user, a).Messages.Last().Model);
    }

    [Fact]
    public async Task Codex_unavailable_or_revoked_never_falls_back_to_another_provider()
    {
        var id = bots.Create(user, new(Key(), 1, "评审", "pr-v1", "codex:gpt-6.2-sol", null, null)).Id;
        bots.Send(user, id, new(Key(), "review"));
        new CodexModelPolicyService(db).UpdatePolicy(user, new() { AllowChatModelOverride = false, AllowChatReasoningEffortOverride = false });
        var choices = await bots.ModelCatalogAsync(default);
        var choice = Assert.Single(choices.Models, model => model.Provider == "codex");
        Assert.Single(choice.Efforts!);
        await bots.Execute(bots.Claim()!, default);
        Assert.Equal("failed", bots.Detail(user, id).Messages.Last().State);
        bots.SetModel(user, id, new(choice.Id, null));
        provider.CodexAvailable = false;
        Assert.NotNull((await bots.ModelCatalogAsync(default)).CodexUnavailable);
        bots.Send(user, id, new(Key(), "again"));
        await bots.Execute(bots.Claim()!, default);
        Assert.Empty(provider.Inputs);
    }

    [Fact]
    public void Templates_have_distinct_checklists_and_seed_a_copy()
    {
        var templates = bots.Library(user).Templates;
        Assert.True(templates.Length >= 29);
        Assert.Equal(7, templates.Where(t => t.Id != "blank-v1").Select(t => t.Category).Distinct().Count());
        Assert.Equal(templates.Length, templates.DistinctBy(x => x.Id).Count());
        foreach (var item in templates)
        {
            Assert.All(item.Checklist, step => Assert.Contains(step, item.Role));
            var bot = bots.Create(user, new(Key(), 1, item.Name.Replace(" ", ""), item.Id, "model", null, null));
            Assert.Equal(item.Role, bots.Detail(user, bot.Id).Files.Single(f => f.FileName == "SOUL.md").Body);
            Assert.Equal(item.FirstStep, bot.Preview);
        }
    }

    private sealed class Fixture : ILlmChatClient, IModelCatalogService, ICodexChatService, IAgentProviderEnvironmentService
    {
        public bool CodexAvailable { get; set; } = true;
        public List<ChatCompleteRequest> CodexRequests { get; } = [];
        public Task<AgentProviderEnvironmentDto> GetCodexEnvironmentAsync(CancellationToken ct) =>
            Task.FromResult(new AgentProviderEnvironmentDto { Id = "codex", ChatSupported = CodexAvailable, Installed = CodexAvailable });
        public Task<AgentProviderEnvironmentDto> GetDeepSeekEnvironmentAsync(CancellationToken ct) => throw new NotSupportedException();
        public Task<List<AgentProviderEnvironmentDto>> GetEnvironmentsAsync(CancellationToken ct) => throw new NotSupportedException();
        public Task<CodexQuotaResponse> ReadQuotaAsync(CancellationToken ct) => throw new NotSupportedException();
        public Task HeartbeatAsync(AuthenticatedUser account, CodexRuntimeHeartbeatRequest request, CancellationToken ct) => throw new NotSupportedException();
        public TaskCompletionSource? StreamGate { get; set; }
        public async Task<ChatCompleteResponse> CompleteAsync(ChatCompleteRequest request, AgentStreamEventHandler? onEvent, CancellationToken ct)
        {
            lock (Inputs) { Inputs.Add(request.Message); CodexRequests.Add(request); }
            if (onEvent != null)
            {
                await onEvent(new() { Type = "tool", Content = "Codex 正在执行：PRIVATE_COMMAND" }, ct);
                await onEvent(new() { Type = "tool", Content = "Codex 命令输出：PRIVATE_OUTPUT" }, ct);
                await onEvent(new() { Type = "reasoning", Content = "PRIVATE_REASONING" }, ct);
                await onEvent(new() { Type = "tool", Content = "Codex CLI 正在执行：rg PRIVATE_QUERY" }, ct);
                await onEvent(new() { Type = "tool", Content = "Codex CLI 正在执行：Get-Content PRIVATE_FILE" }, ct);
                await onEvent(new() { Type = "tool", Content = "Codex CLI 命令执行完成。" }, ct);
                await onEvent(new() { Type = "content", Content = "正在核对任务" }, ct);
                if (StreamGate != null) await StreamGate.Task.WaitAsync(ct);
            }
            return new ChatCompleteResponse { Answer = "ok" };
        }
        public List<string> Inputs { get; } = [];
        public bool PauseNext { get; set; }
        public ModelCatalog Load(bool redactSecrets = false)
        {
            var value = new ModelCatalog();
            value.Services.Llm.Profiles = [new CatalogProfile { Id = "fixture", Binding = "ollama", BaseUrl = "http://127.0.0.1", Models = [new CatalogModel { Id = "model", Model = "fixture", Name = "本地测试模型" }] }];
            return value;
        }
        public ModelCatalog Save(ModelCatalog catalog) => throw new NotSupportedException();
        public ApplyResult Apply(ModelCatalog? catalog = null) => throw new NotSupportedException();
        public async Task<LlmChatResult> CompleteAsync(IReadOnlyList<LlmMessage> messages, string? modelId, CancellationToken token)
        {
            lock (Inputs) Inputs.Add(messages.Last().Content);
            if (PauseNext) { PauseNext = false; await Task.Delay(Timeout.Infinite, token); }
            return new LlmChatResult { Text = "ok" };
        }
        public async IAsyncEnumerable<LlmStreamChunk> StreamAsync(IReadOnlyList<LlmMessage> messages, string? modelId,
            [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken token)
        {
            yield return new LlmStreamChunk { ReasoningContent = "PRIVATE_REASONING", Model = "fixture-runtime" };
            yield return new LlmStreamChunk { Content = "o" };
            await CompleteAsync(messages, modelId, token);
            yield return new LlmStreamChunk { Content = "k", ProviderStreamCompleted = true };
        }
    }
}
