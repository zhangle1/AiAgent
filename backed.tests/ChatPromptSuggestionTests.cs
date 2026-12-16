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
        Assert.NotNull(request.SamplePrompt);
        Assert.Equal(expected, await request.SamplePrompt(deadline.Token));
        var calls = fixture.Calls();
        Assert.Single(calls, call => call.GetProperty("method").GetString() == "initialize");
        Assert.Single(calls, call => call.GetProperty("method").GetString() == "turn/start");
        Assert.DoesNotContain(calls, call => call.GetProperty("method").GetString() == "thread/resume");
        var sample = Assert.Single(calls, call => call.GetProperty("method").GetString() == "thread/sample").GetProperty("params");
        Assert.Equal("persistent-thread", sample.GetProperty("threadId").GetString());
        Assert.Equal("t1", sample.GetProperty("expectedTurnId").GetString());
        Assert.True(sample.GetProperty("disableMcp").GetBoolean());
        Assert.False(sample.GetProperty("allowInProgressTurn").GetBoolean());
    }

    [Fact]
    public async Task NextTurnCancelsSamplingAndKeepsTheOriginalStdioReaderUsable()
    {
        using var fixture = new ChatGoalTests.Fixture("sample-hold");
        using var codex = fixture.Service();
        var first = fixture.Request();
        first.PromptSuggestions = true;
        string? thread = null;
        first.ConversationContext = new() { LoadThread = _ => thread, SaveThread = (_, id) => thread = id };
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        await codex.CompleteAsync(first, null, deadline.Token);
        var sampling = first.SamplePrompt!(deadline.Token);
        while (!fixture.Calls().Any(call => call.GetProperty("method").GetString() == "thread/sample"))
            await Task.Delay(15, deadline.Token);

        var next = fixture.Request();
        next.ConversationContext = first.ConversationContext;
        await codex.CompleteAsync(next, null, deadline.Token);
        Assert.Null(await sampling);
        var calls = fixture.Calls();
        Assert.Single(calls, call => call.GetProperty("method").GetString() == "initialize");
        Assert.Single(calls, call => call.GetProperty("method").GetString() == "thread/sample/cancel");
        Assert.Equal(2, calls.Count(call => call.GetProperty("method").GetString() == "turn/start"));
    }

    [Fact]
    public async Task OnlyLatestAssistantMessageOfOwnerCanBeSampledOnce()
    {
        using var fixture = new ChatGoalTests.Fixture();
        fixture.Db.CodeFirst.InitTables<AiChatDelivery>();
        using var service = new ChatPromptSuggestionService(fixture.Db, NullLogger<ChatPromptSuggestionService>.Instance);
        var request = fixture.Request();
        request.CommandId = "sample";
        var calls = 0;
        request.SamplePrompt = _ => { calls++; return Task.FromResult<string?>("请补充一段示例。"); };
        var messageId = fixture.Db.Insertable(new AiChatMessage { SessionId = "session", Role = "assistant", Content = "Done" }).ExecuteReturnBigIdentity();

        Assert.False(service.Remember(request, Owner, messageId));
        request.PromptSuggestions = true;
        Assert.True(service.Remember(request, Owner, messageId));
        Assert.Null((await service.SuggestAsync(new("other", "other"), "session", messageId, default)).Suggestion);
        Assert.Null((await service.SuggestAsync(Owner, "session", messageId - 1, default)).Suggestion);
        Assert.Equal("请补充一段示例。", (await service.SuggestAsync(Owner, "session", messageId, default)).Suggestion);
        Assert.Null((await service.SuggestAsync(Owner, "session", messageId, default)).Suggestion);
        Assert.Equal(1, calls);
    }

    [Theory]
    [InlineData("看看 `WipService.Post` 是怎么校验重复报工的。", "看看 `WipService.Post` 是怎么校验重复报工的。")]
    [InlineData("NO_PREDICTION", null)]
    [InlineData("```sql", null)]
    public async Task PredictionKeepsInlineCodeInAnOrdinaryFollowUp(string sampled, string? expected)
    {
        using var fixture = new ChatGoalTests.Fixture();
        fixture.Db.CodeFirst.InitTables<AiChatDelivery>();
        using var service = new ChatPromptSuggestionService(fixture.Db, NullLogger<ChatPromptSuggestionService>.Instance);
        var request = fixture.Request();
        request.Message = "看看工序报工的逻辑";
        request.CommandId = "reporting";
        request.PromptSuggestions = true;
        request.SamplePrompt = _ => Task.FromResult<string?>(sampled);
        var messageId = fixture.Db.Insertable(new AiChatMessage
        {
            SessionId = "session", Role = "assistant", Content = "普通报工通过 WipService.Post 校验重复提交和数量。"
        }).ExecuteReturnBigIdentity();

        Assert.True(service.Remember(request, Owner, messageId));
        Assert.Equal(expected, (await service.SuggestAsync(Owner, "session", messageId, default)).Suggestion);
    }

    [Fact]
    public async Task NewUserMessageDiscardsAnInFlightPrediction()
    {
        using var fixture = new ChatGoalTests.Fixture();
        fixture.Db.CodeFirst.InitTables<AiChatDelivery>();
        var release = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var service = new ChatPromptSuggestionService(fixture.Db, NullLogger<ChatPromptSuggestionService>.Instance);
        var request = fixture.Request();
        request.CommandId = "sample";
        request.PromptSuggestions = true;
        var calls = 0;
        request.SamplePrompt = _ => { calls++; return release.Task; };
        var messageId = fixture.Db.Insertable(new AiChatMessage { SessionId = "session", Role = "assistant" }).ExecuteReturnBigIdentity();
        Assert.True(service.Remember(request, Owner, messageId));

        var suggestion = service.SuggestAsync(Owner, "session", messageId, default);
        Assert.Equal(1, calls);
        fixture.Db.Insertable(new AiChatMessage { SessionId = "session", Role = "user", Content = "New message" }).ExecuteCommand();
        release.SetResult("请补充一段示例。");
        Assert.Null((await suggestion).Suggestion);
    }

}
