using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Orchestration;
using Microsoft.Extensions.Logging.Abstractions;

namespace AiAgent.Backend.Tests;

public sealed class ChatPromptSuggestionTests
{
    private static readonly AuthenticatedUser Owner = new("owner", "fixture");

    [Theory]
    [InlineData("complete", "请补充一段示例。")]
    [InlineData("sample-stale", null)]
    public async Task NativePredictionSamplesExactTurnWithoutStartingAnotherTurn(string mode, string? expected)
    {
        using var fixture = new ChatGoalTests.Fixture(mode);
        using var codex = fixture.Service();
        var request = fixture.Request();
        request.PromptSuggestions = true;
        request.ConversationContext = new() { LoadThread = _ => null, SaveThread = (_, _) => { } };
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));

        await codex.CompleteAsync(request, null, deadline.Token);
        var target = Assert.IsType<CodexPromptSuggestionTarget>(request.PromptSuggestionTarget);
        Assert.Equal("t1", target.TurnId);
        Assert.Equal(expected, await ((IChatPromptSampler)codex).SamplePromptAsync(target, deadline.Token));
        var calls = fixture.Calls();
        Assert.Single(calls, call => call.GetProperty("method").GetString() == "turn/start");
        var resume = Assert.Single(calls, call => call.GetProperty("method").GetString() == "thread/resume").GetProperty("params");
        Assert.Equal("read-only", resume.GetProperty("sandbox").GetString());
        Assert.True(resume.GetProperty("excludeTurns").GetBoolean());
        var sample = Assert.Single(calls, call => call.GetProperty("method").GetString() == "thread/sample").GetProperty("params");
        Assert.Equal("persistent-thread", sample.GetProperty("threadId").GetString());
        Assert.Equal("t1", sample.GetProperty("expectedTurnId").GetString());
        Assert.True(sample.GetProperty("disableMcp").GetBoolean());
        Assert.False(sample.GetProperty("allowInProgressTurn").GetBoolean());
    }

    [Fact]
    public async Task OnlyLatestAssistantMessageOfOwnerCanBeSampledOnce()
    {
        using var fixture = new ChatGoalTests.Fixture();
        fixture.Db.CodeFirst.InitTables<AiChatDelivery>();
        var sampler = new Sampler();
        using var service = new ChatPromptSuggestionService(fixture.Db, sampler, NullLogger<ChatPromptSuggestionService>.Instance);
        var request = fixture.Request();
        request.CommandId = "sample";
        request.PromptSuggestionTarget = new(fixture.Root, "thread", "turn");
        var messageId = fixture.Db.Insertable(new AiChatMessage { SessionId = "session", Role = "assistant", Content = "Done" }).ExecuteReturnBigIdentity();

        Assert.False(service.Remember(request, Owner, messageId));
        request.PromptSuggestions = true;
        Assert.True(service.Remember(request, Owner, messageId));
        Assert.Null((await service.SuggestAsync(new("other", "other"), "session", messageId, default)).Suggestion);
        Assert.Null((await service.SuggestAsync(Owner, "session", messageId - 1, default)).Suggestion);
        Assert.Equal("请补充一段示例。", (await service.SuggestAsync(Owner, "session", messageId, default)).Suggestion);
        Assert.Null((await service.SuggestAsync(Owner, "session", messageId, default)).Suggestion);
        Assert.Equal(1, sampler.Calls);
    }

    [Fact]
    public async Task NewUserMessageDiscardsAnInFlightPrediction()
    {
        using var fixture = new ChatGoalTests.Fixture();
        fixture.Db.CodeFirst.InitTables<AiChatDelivery>();
        var release = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var sampler = new Sampler(release.Task);
        using var service = new ChatPromptSuggestionService(fixture.Db, sampler, NullLogger<ChatPromptSuggestionService>.Instance);
        var request = fixture.Request();
        request.CommandId = "sample";
        request.PromptSuggestions = true;
        request.PromptSuggestionTarget = new(fixture.Root, "thread", "turn");
        var messageId = fixture.Db.Insertable(new AiChatMessage { SessionId = "session", Role = "assistant" }).ExecuteReturnBigIdentity();
        Assert.True(service.Remember(request, Owner, messageId));

        var suggestion = service.SuggestAsync(Owner, "session", messageId, default);
        Assert.Equal(1, sampler.Calls);
        fixture.Db.Insertable(new AiChatMessage { SessionId = "session", Role = "user", Content = "New message" }).ExecuteCommand();
        release.SetResult("请补充一段示例。");
        Assert.Null((await suggestion).Suggestion);
    }

    private sealed class Sampler(Task<string?>? result = null) : IChatPromptSampler
    {
        public int Calls { get; private set; }
        public Task<string?> SamplePromptAsync(CodexPromptSuggestionTarget target, CancellationToken cancellationToken)
        {
            Calls++;
            return result ?? Task.FromResult<string?>("请补充一段示例。");
        }
    }
}
