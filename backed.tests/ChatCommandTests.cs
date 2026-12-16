using AiAgent.Backend.Services.Chat.Orchestration;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Agentic;
using SqlSugar;
using System.IO;
using System.Diagnostics.Metrics;
using System.Reflection;
using AiAgent.Backend.Services.Memory;
using AiAgent.Backend.Services.Usage;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.Logging.Abstractions;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using AiAgent.Backend.Services.WorkCanvas;

namespace AiAgent.Backend.Tests;

public sealed partial class ChatCommandTests : IDisposable
{
    private readonly string path = Path.Combine(Path.GetTempPath(), $"chat-command-{Guid.NewGuid():N}.db");
    private readonly SqlSugarScope db;
    private readonly ChatCommandStore store;
    private readonly AuthenticatedUser user = new("owner", "fixture");
    public ChatCommandTests()
    {
        db = new SqlSugarScope(new ConnectionConfig {
            DbType = DbType.Sqlite, ConnectionString = $"Data Source={path};Pooling=False", IsAutoCloseConnection = true,
            InitKeyType = InitKeyType.Attribute, ConfigureExternalServices = new() { EntityService = (_, column) => {
                if (column.DataType == "nvarchar(max)") column.DataType = "text";
                if (column.IsIdentity) column.DataType = "INTEGER";
            } }
        });
        db.CodeFirst.InitTables(typeof(AiChatCommand), typeof(AiChatCommandEvent), typeof(AiChatSession));
        db.Insertable(new AiChatSession { Id = "session", UserId = user.Id, Title = "fixture" }).ExecuteCommand();
        store = new ChatCommandStore(db);
    }
    private ChatCompleteRequest Request(string id = "command") => new() { CommandId = id, SessionId = "session", RuntimeUserId = user.Id, Message = "hello" };

    [Fact]
    public async Task HistoryRefreshReadsOnlyNewMessagesAndKeepsSessionSummary()
    {
        db.CodeFirst.InitTables(typeof(AiChatMessage));
        var sessions = Sessions();
        var longAnswer = string.Concat(Enumerable.Repeat("历史问题与回复", 300));
        db.Insertable(Enumerable.Range(1, 24).Select(index => new AiChatMessage
        {
            SessionId = "session", Role = index % 2 == 0 ? "ASSISTANT" : "user", Content = longAnswer,
            MetadataJson = index % 2 == 0 ? "{\"model_id\":\"fixture-model\",\"model\":\"Fixture\"}" : null
        }).ToList()).ExecuteCommand();
        var first = (await sessions.GetAsync(user, "session", default))!;
        var after = first.Messages[^1].Id;
        db.Insertable(new AiChatMessage { SessionId = "session", Role = "user", Content = "继续" }).ExecuteCommand();

        var full = (await sessions.GetAsync(user, "session", default))!;
        var incremental = (await sessions.GetAsync(user, "session", default, after))!;
        Assert.Equal(after, incremental.MessagesAfterId);
        Assert.Equal(full.MessageCount, incremental.MessageCount);
        Assert.Equal("继续", Assert.Single(incremental.Messages).Content);
        Assert.Equal(full.Messages[^1].Id, incremental.Messages[0].Id);
        Assert.Empty((await sessions.GetAsync(user, "session", default, full.Messages[^1].Id))!.Messages);
        Assert.Null(await sessions.GetAsync(new AuthenticatedUser("other", "other"), "session", default, after));
        Assert.True(JsonSerializer.SerializeToUtf8Bytes(incremental).Length < JsonSerializer.SerializeToUtf8Bytes(full).Length / 20);

        var summary = Assert.Single(await sessions.ListAsync(user, 50, default));
        Assert.Equal(full.MessageCount, summary.MessageCount);
        Assert.Equal("继续", summary.LastMessage);
        Assert.Equal("fixture-model", summary.ModelId);
        Assert.Equal("Fixture", summary.Model);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ProviderStartIsPublishedOnlyWhenRequested(bool publish)
    {
        var events = new List<AgentStreamEvent>();
        var output = new ChatProviderOutput(null, (item, _) => { events.Add(item); return Task.CompletedTask; }, publishProviderStart: publish);
        await output.ReceiveAsync(new() { Type = "provider_request_started" }, default);
        await output.ReceiveAsync(new() { Type = "provider_request_started" }, default);
        Assert.True(output.ProviderStarted);
        if (publish) Assert.Equal("provider_request_started", Assert.Single(events).Type);
        else Assert.Empty(events);
    }

    [Fact]
    public async Task CountsCanvasProviderStartsFromTheDurableCommandAndExcludesReplay()
    {
        using var listener = new MeterListener();
        var outcomes = new List<string>();
        listener.InstrumentPublished = (instrument, target) =>
        {
            if (instrument.Meter.Name == CanvasCollaborationMetrics.MeterName && instrument.Name == "aiagent.canvas.collaboration.provider_starts")
                target.EnableMeasurementEvents(instrument);
        };
        listener.SetMeasurementEventCallback<long>((_, count, tags, _) =>
        {
            Assert.Equal(1, count);
            outcomes.Add(tags[0].Value!.ToString()!);
        });
        listener.Start();

        var request = Request(ChatCommandStore.CanvasCollaborationCommandPrefix + Guid.NewGuid().ToString("N"));
        var key = ChatCommandStore.Key(user.Id, request.CommandId!);
        using var lease = store.Begin(request, user)!;
        Assert.True(lease.IsOwner);

        db.Ado.ExecuteCommand("""
            CREATE TRIGGER reject_provider_start_event BEFORE INSERT ON ai_chat_command_event
            BEGIN SELECT RAISE(ABORT, 'fixture start event insert failure'); END
            """);
        var rejected = Assert.ThrowsAny<Exception>(() => lease.Append(new() { Type = "provider_request_started" }));
        Assert.Contains("fixture start event insert failure", rejected.Message);
        Assert.Equal(0L, db.Queryable<AiChatCommand>().InSingle(key).ProviderStartCount);
        Assert.Empty(outcomes);
        db.Ado.ExecuteCommand("DROP TRIGGER reject_provider_start_event");

        ChatProviderOutput ObserveExecution() => new(null, (item, _) =>
        {
            lease.Append(item);
            return Task.CompletedTask;
        }, publishProviderStart: true);
        var first = ObserveExecution();
        await first.ReceiveAsync(new() { Type = "provider_request_started" }, default);
        await first.ReceiveAsync(new() { Type = "provider_request_started" }, default);
        Assert.Equal(1L, db.Queryable<AiChatCommand>().InSingle(key).ProviderStartCount);
        Assert.Equal("first", Assert.Single(outcomes));

        await ObserveExecution().ReceiveAsync(new() { Type = "provider_request_started" }, default);
        Assert.Equal(2L, db.Queryable<AiChatCommand>().InSingle(key).ProviderStartCount);
        Assert.Equal(["first", "repeated"], outcomes);
        lease.Append(new() { Type = "completed" });

        using var duplicate = new ChatCommandStore(db).Begin(request, user)!;
        Assert.False(duplicate.IsOwner);
        var replay = new List<string>();
        await duplicate.ReplayAsync((item, _) => { replay.Add(item.Type); return Task.CompletedTask; }, default);
        Assert.Equal(["provider_request_started", "provider_request_started", "completed"], replay);
        Assert.Equal(["first", "repeated"], outcomes);
    }

    [Fact]
    public void RecoversAProviderStartCountFromLegacyJournalEvents()
    {
        var row = new AiChatCommand { Id = "legacy-canvas-command", SessionId = "session", Status = "running" };
        db.Insertable(row).ExecuteCommand();
        db.Insertable(new[]
        {
            new AiChatCommandEvent { CommandId = row.Id, PayloadJson = """{"content":"provider_request_started","type":"content"}""" },
            new AiChatCommandEvent { CommandId = row.Id, PayloadJson = """{"content":"","type":"provider_request_started"}""" },
        }).ExecuteCommand();
        using var running = new ChatCommandStore.Lease(store, row, owner: true, trackCanvasStarts: true);
        running.Append(new() { Type = "provider_request_started" });
        Assert.Equal(2L, db.Queryable<AiChatCommand>().InSingle(row.Id).ProviderStartCount);
    }

    [Fact]
    public async Task BurstOutputPreservesFirstTextBoundariesAndDurableReplay()
    {
        using var lease = store.Begin(Request(), user)!;
        var live = new List<(string Type, string Text)>();
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var output = new ChatProviderOutput(null, (item, _) => {
            lease.Append(item);
            live.Add((item.Type, item.Content));
            return Task.CompletedTask;
        });
        Task Send(string type, string text) => output.ReceiveAsync(new() { Type = type, Content = text }, default);
        await Send("content", "首");
        Assert.Equal(("content", "首"), Assert.Single(live));
        var first = clock.ElapsedMilliseconds;
        for (var i = 0; i < 512; i++) await Send("content", i.ToString() + ",");
        await Send("tool", "检查");
        await Send("content", "尾");
        await output.CompleteProviderAsync(default);
        lease.Append(new() { Type = "completed" });
        var elapsed = clock.ElapsedMilliseconds;
        var expected = "首" + string.Concat(Enumerable.Range(0, 512).Select(i => i + ",")) + "尾";
        Assert.Equal(expected, output.Content);
        Assert.Equal(("tool", "检查"), live[^2]);
        Assert.Equal(("content", "尾"), live[^1]);
        using var reader = store.Begin(Request(), user)!;
        var replay = new List<(string, string)>();
        await reader.ReplayAsync((item, _) => { replay.Add((item.Type, item.Content)); return Task.CompletedTask; }, default);
        Assert.Equal(live.Append(("completed", "")), replay);
        Assert.True(replay.Count < 514, "A burst should require fewer durable writes than text fragments.");
        Assert.Equal(expected, string.Concat(live.Where(x => x.Type == "content").Select(x => x.Text)));
        Console.WriteLine($"SQLite / 514 text fragments: first={first} ms, through completion={elapsed} ms, durable events={replay.Count}");
    }

    [Fact]
    public async Task SparseTextIsPublishedWhileProviderIsIdleAndMetadataChangesStaySeparate()
    {
        var second = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var sent = new List<(string, string?)>();
        var output = new ChatProviderOutput(null, (item, _) => {
            sent.Add((item.Content, item.Model));
            if (item.Content == "二") second.TrySetResult();
            return Task.CompletedTask;
        });
        Task Text(string text, string model) => output.ReceiveAsync(new() { Type = "content", Content = text, Model = model }, default);
        await Text("一", "A");
        await Text("二", "A");
        await second.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await Text("三", "A");
        await Text("四", "B");
        await output.CompleteProviderAsync(default);
        Assert.Equal(new[] { ("一", "A"), ("二", "A"), ("三", "A"), ("四", "B") }, sent);
    }

    [Fact]
    public async Task CodexFinalSnapshotDrainsTextAndMatchesSavedAnswer()
    {
        var sent = new List<string>();
        var output = new ChatProviderOutput(null, (item, _) => { sent.Add(item.Type + ":" + item.Content); return Task.CompletedTask; });
        await output.ReceiveAsync(new() { Type = "content", Content = "草" }, default);
        await output.ReceiveAsync(new() { Type = "content", Content = "稿" }, default);
        await output.ReceiveAsync(new() { Type = "done", Content = "最终正文及文件链接", Metadata = new() { ["agent"] = "codex" } }, default);
        Assert.Equal(new[] { "content:草", "content:稿", "done:最终正文及文件链接" }, sent);
        Assert.Equal("最终正文及文件链接", output.Content);
    }

    [Fact]
    public async Task ParallelAdmissionHasOneOwnerAndOneDurableCommand()
    {
        var leases = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(() => store.Begin(Request(), user)!)));
        Assert.Single(leases, lease => lease.IsOwner);
        Assert.Equal(1, db.Queryable<AiChatCommand>().Count());
        foreach (var lease in leases) lease.Dispose();
    }

    [Fact]
    public void TerminalEventAndCommandOutcomeRollBackTogether()
    {
        using var command = store.Begin(Request(), user)!;
        db.Ado.ExecuteCommand("CREATE TRIGGER fail_completion BEFORE UPDATE ON ai_chat_command WHEN NEW.Status = 'completed' BEGIN SELECT RAISE(ABORT, 'fixture'); END;");
        Assert.ThrowsAny<Exception>(() => command.Append(new() { Type = "completed" }));
        Assert.Equal(0, db.Queryable<AiChatCommandEvent>().Count());
        Assert.Equal("running", db.Queryable<AiChatCommand>().Single().Status);
        db.Ado.ExecuteCommand("DROP TRIGGER fail_completion");
        command.Append(new() { Type = "completed" });
        Assert.Equal(1, db.Queryable<AiChatCommandEvent>().Count());
        Assert.Equal("completed", db.Queryable<AiChatCommand>().Single().Status);
    }

    [Fact]
    public async Task DuplicateReplaysFullOutputAndCompletionWithoutStartingAgain()
    {
        using var first = store.Begin(Request(), user)!;
        first.Append(new AgentStreamEvent { Type = "content", Content = "你好" });
        first.Append(new AgentStreamEvent { Type = "content", Content = "世界" });
        first.Append(new AgentStreamEvent { Type = "completed" });
        using var duplicate = new ChatCommandStore(db).Begin(Request(), user)!;
        Assert.False(duplicate.IsOwner);
        var events = new List<AgentStreamEvent>();
        await duplicate.ReplayAsync((value, _) => { events.Add(value); return Task.CompletedTask; }, default);
        Assert.Equal(new[] { "content", "content", "completed" }, events.Select(x => x.Type));
        Assert.Equal("你好世界", string.Concat(events.Select(x => x.Content)));
    }

    [Fact]
    public async Task ActiveDuplicateReadsPastAndFutureEvents()
    {
        using var first = store.Begin(Request(), user)!;
        first.Append(new AgentStreamEvent { Type = "content", Content = "past" });
        using var duplicate = store.Begin(Request(), user)!;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var events = new List<AgentStreamEvent>();
        var replay = duplicate.ReplayAsync((value, _) => {
            events.Add(value);
            if (value.Content == "past") first.Append(new AgentStreamEvent { Type = "completed" });
            return Task.CompletedTask;
        }, timeout.Token);
        await replay;
        Assert.Equal(new[] { "content", "completed" }, events.Select(x => x.Type));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CancelOrRestartPreservesPartialOutputAndStopsReplay(bool restart)
    {
        var first = store.Begin(Request(), user)!;
        first.Append(new AgentStreamEvent { Type = "content", Content = "partial" });
        if (restart) db.Updateable<AiChatCommand>().SetColumns(x => x.InstanceId == "old-process").Where(x => x.SessionId == "session").ExecuteCommand();
        else first.Dispose();
        var request = Request(); request.RecoverOnly = true; request.Message = "";
        using var recovered = store.Begin(request, user)!;
        var events = new List<AgentStreamEvent>();
        await recovered.ReplayAsync((value, _) => { events.Add(value); return Task.CompletedTask; }, default);
        Assert.Equal("partial", events[0].Content);
        Assert.Equal("error", events[1].Type);
        Assert.Equal(true, events[1].Metadata["outcome_unknown"]);
        Assert.False(recovered.IsOwner);
        first.Dispose();
    }

    [Fact]
    public void SameIdCannotChangeMessageModelOrPermissions()
    {
        using var first = store.Begin(Request(), user)!;
        var changed = Request(); changed.Message = "different";
        Assert.Throws<InvalidOperationException>(() => store.Begin(changed, user));
        changed = Request(); changed.CodexModelId = "different";
        Assert.Throws<InvalidOperationException>(() => store.Begin(changed, user));
        changed = Request(); changed.CodexSandboxMode = "full-access";
        Assert.Throws<InvalidOperationException>(() => store.Begin(changed, user));
    }

    [Fact]
    public void DifferentOperationsCanHaveIdenticalTextAndMissingRecoveryCannotExecute()
    {
        using var first = store.Begin(Request("one"), user)!;
        using var second = store.Begin(Request("two"), user)!;
        Assert.True(first.IsOwner && second.IsOwner);
        var recovery = Request("missing"); recovery.RecoverOnly = true;
        Assert.Throws<InvalidOperationException>(() => store.Begin(recovery, user));
        Assert.Equal(2, db.Queryable<AiChatCommand>().Count());
    }

    [Fact]
    public void OtherUsersAndDeletedSessionsCannotRecover()
    {
        using var first = store.Begin(Request(), user)!;
        var other = new AuthenticatedUser("other", "other");
        var request = Request(); request.RuntimeUserId = other.Id;
        Assert.Throws<UnauthorizedAccessException>(() => store.Begin(request, other));
        db.Updateable<AiChatSession>().SetColumns(x => x.IsDeleted == true).Where(x => x.Id == "session").ExecuteCommand();
        Assert.Throws<UnauthorizedAccessException>(() => store.Begin(Request(), user));
    }

    [Fact]
    public void DiagnosticsAndBrowserRuntimeDoNotChangeFingerprintButSkillsDo()
    {
        var request = Request(); var fingerprint = ChatCommandStore.Fingerprint(request);
        request.ClientRuntimeId = "new-tab"; request.TraceId = "trace"; request.DebugTrace = true;
        Assert.Equal(fingerprint, ChatCommandStore.Fingerprint(request));
        request.SkillInvocations = [new ChatSkillReference { Id = "skill", Version = "v1" }];
        Assert.NotEqual(fingerprint, ChatCommandStore.Fingerprint(request));
    }

    [Fact]
    public void RecoveryCanCancelTheOriginalExecution()
    {
        using var first = store.Begin(Request(), user)!;
        var token = first.Link(default);
        Assert.False(token.IsCancellationRequested);
        Assert.True(store.Cancel(Request(), user));
        Assert.True(token.IsCancellationRequested);
        first.Dispose();
        Assert.False(store.Cancel(Request(), user));
    }

    private ChatSessionService Sessions(IProjectAccessService? access = null) =>
        new(db, null!, null!, access!, null!, null!, NullLogger<ChatSessionService>.Instance);

    [Theory]
    [InlineData("other")]
    [InlineData("deleted")]
    [InlineData("archived")]
    public void PreparingCommandCannotReplaceUnavailableSession(string state)
    {
        var session = db.Queryable<AiChatSession>().InSingle("session");
        session.UserId = state == "other" ? "other" : user.Id;
        session.IsDeleted = state == "deleted";
        session.IsArchived = state == "archived";
        db.Updateable(session).ExecuteCommand();
        var request = Request();
        Assert.Throws<UnauthorizedAccessException>(() => Sessions().PrepareCommandSession(user, request));
        Assert.Equal("session", request.SessionId);
        Assert.Equal(1, db.Queryable<AiChatSession>().Count());
        Assert.Empty(db.Queryable<AiChatCommand>().ToList());
    }

    [Fact]
    public void RecoveryCannotCreateMissingSessionAndDeniedProjectsLeaveNoSession()
    {
        db.Deleteable<AiChatSession>().ExecuteCommand();
        var recovery = Request(); recovery.RecoverOnly = true;
        Sessions().PrepareCommandSession(user, recovery);
        Assert.Throws<UnauthorizedAccessException>(() => store.Begin(recovery, user));
        var access = DispatchProxy.Create<IProjectAccessService, Collaborator>();
        ((Collaborator)(object)access).InvokeMethod = (_, _) => false;
        var request = Request(); request.CodeProjectId = 42;
        Assert.Throws<InvalidOperationException>(() => Sessions(access).PrepareCommandSession(user, request));
        Assert.Empty(db.Queryable<AiChatSession>().ToList());
        Assert.Empty(db.Queryable<AiChatCommand>().ToList());
    }

    [Fact]
    public async Task ConcurrentFirstCommandsCreateOneSessionAndOneOwner()
    {
        db.Deleteable<AiChatSession>().ExecuteCommand();
        var leases = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(() => {
            var request = Request();
            Sessions().PrepareCommandSession(user, request);
            return store.Begin(request, user)!;
        })));
        Assert.Single(leases, lease => lease.IsOwner);
        Assert.Equal(1, db.Queryable<AiChatSession>().Count());
        Assert.Equal(1, db.Queryable<AiChatCommand>().Count());
        foreach (var lease in leases) lease.Dispose();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FirstMessageCreatesSessionBeforeAdmissionAndDuplicateOnlyReplays(bool websocket)
    {
        db.Deleteable<AiChatSession>().ExecuteCommand();
        db.CodeFirst.InitTables<AiChatMessage>();
        var sessions = Sessions();
        var historyCalls = 0;
        object? Invoke(MethodInfo method, object?[]? args)
        {
            if (method.Name == "TryGetCurrentUserAsync") return Task.FromResult<AuthenticatedUser?>(user);
            if (method.Name == "PrepareCommandSession") return method.Invoke(sessions, args);
            if (method.Name == "RecordUserMessageAsync")
            {
                Assert.True(db.Queryable<AiChatSession>().Any(x => x.Id == "session" && x.UserId == user.Id));
                historyCalls++;
                db.Insertable(new AiChatMessage { SessionId = "session", Role = "user", Content = "hello" }).ExecuteCommand();
            }
            if (method.ReturnType == typeof(Task)) return Task.CompletedTask;
            if (method.ReturnType.IsGenericType && method.ReturnType.GetGenericTypeDefinition() == typeof(Task<>))
                return typeof(Task).GetMethod(nameof(Task.FromResult))!.MakeGenericMethod(method.ReturnType.GenericTypeArguments[0]).Invoke(null, [null]);
            return null;
        }
        var engine = new ChatEngine();
        using var services = TransportServices(engine, Invoke);
        var dispatcher = services.GetRequiredService<IChatDispatcher>();
        var context = new DefaultHttpContext { RequestServices = services };
        for (var attempt = 0; attempt < 2; attempt++)
        {
            string output;
            if (websocket)
            {
                using var socket = new FixtureSocket(JsonSerializer.Serialize(Request()));
                context.Features.Set<IHttpWebSocketFeature>(new SocketFeature(socket));
                var handler = new ChatWebSocketHandler(services.GetRequiredService<IAuthService>(), dispatcher);
                await handler.HandleClientAsync(context);
                output = string.Join("\n", socket.Sent);
            }
            else
            {
                context.Response.Body = new MemoryStream();
                var app = CreateHttpApp(services, context, dispatcher);
                await app.CompleteStream(Request(), default);
                context.Response.Body.Position = 0;
                output = await new StreamReader(context.Response.Body).ReadToEndAsync();
            }
            Assert.DoesNotContain("error", output);
            Assert.Contains("completed", output);
        }
        Assert.Equal(1, engine.Calls);
        Assert.Equal(1, historyCalls);
        Assert.Equal(1, db.Queryable<AiChatMessage>().Count());
        Assert.Equal(1, db.Queryable<AiChatCommand>().Count());
    }

    [Fact]
    public async Task SseDuplicateDoesNotRepeatHistoryUsageOrModelExecution()
    {
        var calls = new List<string>();
        object? Invoke(MethodInfo method, object?[]? _)
        {
            calls.Add(method.Name);
            if (method.Name == "TryGetCurrentUserAsync") return Task.FromResult<AuthenticatedUser?>(user);
            if (method.ReturnType == typeof(Task)) return Task.CompletedTask;
            if (method.ReturnType.IsGenericType && method.ReturnType.GetGenericTypeDefinition() == typeof(Task<>))
                return typeof(Task).GetMethod(nameof(Task.FromResult))!.MakeGenericMethod(method.ReturnType.GenericTypeArguments[0]).Invoke(null, [null]);
            return null;
        }
        var engine = new ChatEngine();
        using var services = TransportServices(engine, Invoke);
        var dispatcher = services.GetRequiredService<IChatDispatcher>();
        var context = new DefaultHttpContext { RequestServices = services };
        context.Response.Body = new MemoryStream();
        var app = CreateHttpApp(services, context, dispatcher);
        await app.CompleteStream(Request(), default);
        context.Response.Body = new MemoryStream();
        await app.CompleteStream(Request(), default);
        Assert.Equal(1, engine.Calls);
        Assert.Equal(1, calls.Count(x => x == "RecordUserMessageAsync"));
        Assert.Equal(1, calls.Count(x => x == "RecordAssistantMessageAsync"));
        Assert.Equal(1, calls.Count(x => x == "RecordAsync"));
        context.Response.Body.Position = 0;
        var response = await new StreamReader(context.Response.Body).ReadToEndAsync();
        Assert.Contains("answer", response);
        Assert.Contains("completed", response);

        using var socket = new FixtureSocket(JsonSerializer.Serialize(Request()));
        context.Features.Set<IHttpWebSocketFeature>(new SocketFeature(socket));
        var handler = new ChatWebSocketHandler(services.GetRequiredService<IAuthService>(), dispatcher);
        await handler.HandleClientAsync(context);
        Assert.Equal(1, engine.Calls);
        Assert.Equal(1, calls.Count(x => x == "RecordUserMessageAsync"));
        Assert.Contains(socket.Sent, value => value.Contains("answer"));
        Assert.Contains(socket.Sent, value => value.Contains("completed"));
    }

    [Fact]
    public async Task CompleteUsesSharedPreparationAndFinalizesHistoryBeforeAccounting()
    {
        var calls = new List<string>();
        object? Invoke(MethodInfo method, object?[]? args)
        {
            calls.Add(method.Name);
            if (method.Name == "RecordAssistantMessageAsync")
            {
                Assert.Equal("answer", args![2]);
                Assert.Null(args[3]);
            }
            if (method.Name == "TryGetCurrentUserAsync") return Task.FromResult<AuthenticatedUser?>(user);
            if (method.Name == "BuildPromptContextAsync") return Task.FromResult("context");
            return Task.CompletedTask;
        }

        var engine = new ChatEngine();
        using var services = TransportServices(engine, Invoke);
        var app = CreateHttpApp(services, new DefaultHttpContext { RequestServices = services },
            services.GetRequiredService<IChatDispatcher>());
        var request = new ChatCompleteRequest { SessionId = "session", Message = "hello" };
        var result = await app.Complete(request, default);

        Assert.Equal("answer", result.Content);
        Assert.Equal(1, engine.Calls);
        Assert.Equal(user.Id, request.RuntimeUserId);
        Assert.Equal("context", request.ServerMemoryContext);
        Assert.Equal(["RecordUserMessageAsync", "BuildPromptContextAsync", "RecordAssistantMessageAsync", "RecordAsync"],
            calls.Where(name => name is "RecordUserMessageAsync" or "BuildPromptContextAsync" or "RecordAssistantMessageAsync" or "RecordAsync"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BothStreamTransportsSendSanitizedCodexErrors(bool websocket)
    {
        var request = Request();
        request.Agent = "codex";
        var failure = CodexDiagnosticException.ForRequest(new InvalidOperationException("private fixture detail"), request);
        object? Invoke(MethodInfo method, object?[]? _) => method.Name == "TryGetCurrentUserAsync"
            ? Task.FromException<AuthenticatedUser?>(failure) : throw new InvalidOperationException(method.Name);
        using var services = TransportServices(new ChatEngine(), Invoke);
        var dispatcher = services.GetRequiredService<IChatDispatcher>();
        var context = new DefaultHttpContext { RequestServices = services };
        string output;
        if (websocket)
        {
            using var socket = new FixtureSocket(JsonSerializer.Serialize(request));
            context.Features.Set<IHttpWebSocketFeature>(new SocketFeature(socket));
            await new ChatWebSocketHandler(services.GetRequiredService<IAuthService>(), dispatcher).HandleClientAsync(context);
            output = string.Join("\n", socket.Sent);
        }
        else
        {
            context.Response.Body = new MemoryStream();
            await CreateHttpApp(services, context, dispatcher).CompleteStream(request, default);
            context.Response.Body.Position = 0;
            output = await new StreamReader(context.Response.Body).ReadToEndAsync();
        }
        Assert.Contains("\"type\":\"error\"", output);
        Assert.Contains(failure.DiagnosticId, output);
        Assert.DoesNotContain("private fixture detail", output);
    }

    private static T Stub<T>(Func<MethodInfo, object?[]?, object?> invoke) where T : class
    {
        var value = DispatchProxy.Create<T, Collaborator>();
        ((Collaborator)(object)value).InvokeMethod = invoke;
        return value;
    }

    private ServiceProvider TransportServices(IChatOrchestrator engine, Func<MethodInfo, object?[]?, object?> invoke,
        IChatSessionService? sessions = null, IChatImageAttachmentService? images = null,
        IChatFileAttachmentService? files = null, ChatDeliveryService? deliveries = null, bool hosted = false,
        ChatPromptSuggestionService? suggestions = null)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddChatOrchestration();
        services.AddSingleton(engine);
        services.AddSingleton(store);
        services.AddSingleton(sessions ?? Stub<IChatSessionService>(invoke));
        services.AddSingleton(images ?? Stub<IChatImageAttachmentService>(invoke));
        services.AddSingleton(files ?? Stub<IChatFileAttachmentService>(invoke));
        services.AddSingleton(Stub<IAuthService>(invoke));
        services.AddSingleton(Stub<IUsageStatisticsService>(invoke));
        services.AddSingleton(Stub<IMemoryService>(invoke));
        services.AddSingleton(Stub<IProjectReferenceContextService>(invoke));
        services.AddSingleton(Stub<IMarkdownDocumentReferenceContextService>(invoke));
        services.AddSingleton(Stub<IProjectAgentMarkdownIndexContextService>(invoke));
        services.AddSingleton(Stub<ICodexModelPolicyService>(invoke));
        services.AddSingleton(Stub<IImageOcrPolicyService>(invoke));
        services.AddSingleton(Stub<IChatDebugTraceStore>(invoke));
        services.AddSingleton(Stub<ICodexChatService>(invoke));
        services.AddSingleton(Stub<IChatUploadLibraryService>(invoke));
        if (deliveries is null) services.RemoveAll<ChatDeliveryService>();
        else services.AddSingleton(deliveries);
        if (suggestions is not null) services.AddSingleton(suggestions);
        if (!hosted)
        {
            services.RemoveAll<ChatDeliveryWorker>();
            services.RemoveAll<IHostedService>();
        }
        return services.BuildServiceProvider();
    }

    private static ChatAppService CreateHttpApp(IServiceProvider services, HttpContext context, IChatDispatcher dispatcher) =>
        new(new HttpContextAccessor { HttpContext = context }, services.GetRequiredService<IAuthService>(), dispatcher,
            services.GetRequiredService<IChatImageAttachmentService>(), services.GetRequiredService<IChatFileAttachmentService>(),
            services.GetRequiredService<IChatUploadLibraryService>(), services.GetRequiredService<ICodexChatService>());

    private sealed class SocketFeature(WebSocket socket) : IHttpWebSocketFeature
    {
        public bool IsWebSocketRequest => true;
        public Task<WebSocket> AcceptAsync(WebSocketAcceptContext context) => Task.FromResult(socket);
    }
    private sealed class FixtureSocket(string request, bool waitForPeer = false, Action<string>? observe = null) : WebSocket
    {
        private WebSocketState state = WebSocketState.Open;
        private bool received;
        private readonly TaskCompletionSource peerClose = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource CloseOutputSent { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void Disconnect() => peerClose.TrySetResult();
        public List<string> Sent { get; } = [];
        public override WebSocketCloseStatus? CloseStatus => WebSocketCloseStatus.NormalClosure;
        public override string? CloseStatusDescription => "fixture";
        public override WebSocketState State => state;
        public override string? SubProtocol => null;
        public override void Abort() => state = WebSocketState.Aborted;
        public override void Dispose() => state = WebSocketState.Closed;
        public override async Task CloseAsync(WebSocketCloseStatus status, string? description, CancellationToken token)
        {
            await CloseOutputAsync(status, description, token);
            if (state == WebSocketState.CloseSent) await peerClose.Task.WaitAsync(token);
        }
        public override Task CloseOutputAsync(WebSocketCloseStatus status, string? description, CancellationToken token)
        {
            state = waitForPeer && state == WebSocketState.Open ? WebSocketState.CloseSent : WebSocketState.Closed;
            CloseOutputSent.TrySetResult();
            return Task.CompletedTask;
        }
        public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType type, bool end, CancellationToken token)
        {
            var message = Encoding.UTF8.GetString(buffer);
            Sent.Add(message);
            observe?.Invoke(message);
            return Task.CompletedTask;
        }
        public override async Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken token)
        {
            if (received)
            {
                await peerClose.Task.WaitAsync(token);
                state = state == WebSocketState.CloseSent ? WebSocketState.Closed : WebSocketState.CloseReceived;
                return new WebSocketReceiveResult(0, WebSocketMessageType.Close, true);
            }
            received = true;
            var bytes = Encoding.UTF8.GetBytes(request);
            bytes.AsSpan().CopyTo(buffer.AsSpan());
            return new WebSocketReceiveResult(bytes.Length, WebSocketMessageType.Text, true);
        }
    }

    public class Collaborator : DispatchProxy
    {
        public Func<MethodInfo, object?[]?, object?> InvokeMethod { get; set; } = null!;
        protected override object? Invoke(MethodInfo? method, object?[]? args) => InvokeMethod(method!, args);
    }
    private sealed class ChatEngine : IChatOrchestrator
    {
        public int Calls { get; private set; }
        public Task<ChatCompleteResponse> CompleteAsync(ChatCompleteRequest request, CancellationToken token)
        {
            Calls++;
            return Task.FromResult(new ChatCompleteResponse { Answer = "answer", Content = "answer" });
        }
        public async Task<ChatCompleteResponse> CompleteStreamingAsync(ChatCompleteRequest request, AgentStreamEventHandler? emit, CancellationToken token)
        {
            Calls++;
            if (emit != null) await emit(new AgentStreamEvent { Type = "content", Content = "answer" }, token);
            return new ChatCompleteResponse { Answer = "answer", Content = "answer" };
        }
    }

    public void Dispose() { db.Dispose(); File.Delete(path); }
}
