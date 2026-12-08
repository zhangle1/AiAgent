using System.Collections.Concurrent;
using System.Diagnostics;
using System.Diagnostics.Metrics;
using System.IO;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Dtos.CodeDelivery;
using AiAgent.Backend.Dtos.WorkCanvas;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Entities.Git;
using AiAgent.Backend.Entities.Task;
using AiAgent.Backend.Entities.WorkCanvas;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Agentic;
using AiAgent.Backend.Services.Chat.Orchestration;
using AiAgent.Backend.Services.Chat.Planning;
using AiAgent.Backend.Services.CodeDelivery;
using AiAgent.Backend.Services.CodeRepository;
using AiAgent.Backend.Services.Git;
using AiAgent.Backend.Services.WorkCanvas;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using SqlSugar;

namespace AiAgent.Backend.Tests;

public sealed partial class CanvasCollaborationTests : IDisposable
{
    private readonly string path = Path.Combine(Path.GetTempPath(), $"canvas-collaboration-{Guid.NewGuid():N}.db");
    private readonly SqlSugarScope db;
    private readonly CanvasCollaborationService collaboration;
    private readonly WorkCanvasService canvas;
    private readonly IConfiguration configuration = new ConfigurationBuilder().AddInMemoryCollection().Build();
    private readonly FixtureChat chat;
    private CanvasCollaborationWorkspaces? workspaces;
    private CanvasCollaborationMaterials? materialService;
    private readonly AuthenticatedUser owner = new("canvas-owner", "fixture");
    private readonly string canvasId;

    public CanvasCollaborationTests()
    {
        db = new(new ConnectionConfig
        {
            DbType = DbType.Sqlite, ConnectionString = $"Data Source={path};Pooling=False",
            IsAutoCloseConnection = true, InitKeyType = InitKeyType.Attribute,
            ConfigureExternalServices = new() { EntityService = (_, column) =>
            {
                if (column.DataType == "nvarchar(max)") column.DataType = "text";
                if (column.IsIdentity) column.DataType = "INTEGER";
            } }
        });
        db.CodeFirst.InitTables(typeof(AiWorkCanvas), typeof(AiWorkCanvasNode), typeof(AiWorkCanvasEdge), typeof(AiWorkCanvasCollaboration),
            typeof(AiWorkCanvasCollaborationEvent), typeof(AiWorkCanvasWorkspace), typeof(AiCanvasDelivery), typeof(AiUser), typeof(AiUserCodeProject),
            typeof(AiCodeProject), typeof(AiCodeRepository), typeof(AiChatDelivery), typeof(AiChatSession),
            typeof(AiChatMessage), typeof(AiChatCommand), typeof(AiChatCommandEvent), typeof(AiGitAccount), typeof(AiUserSession),
            typeof(AiCodeChangeSet), typeof(AiCodeChangeSetRepository), typeof(AiRepositoryMaintenanceRun));
        db.Insertable(new AiUser { Id = owner.Id, Username = owner.Username }).ExecuteCommand();
        canvas = new(db);
        collaboration = new(db, canvas, configuration);
        chat = new(db);
        canvasId = canvas.Create(owner, new() { Name = "Fixture" }).Id;
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task BackgroundDispatchWakesOnCommittedApprovalAndCompletionOrRecoversWithoutApprovalNotification(bool notifyApproval)
    {
        var first = AddNode("First");
        var dependent = AddNode("Dependent");
        Link(first, dependent);
        var wakeup = new CanvasCollaborationWakeup();
        var observedStages = new ConcurrentQueue<string>();
        using var meter = new MeterListener();
        meter.InstrumentPublished = (instrument, target) =>
        {
            if (instrument.Meter.Name == CanvasCollaborationMetrics.MeterName && instrument.Name == "aiagent.canvas.collaboration.duration")
                target.EnableMeasurementEvents(instrument);
        };
        meter.SetMeasurementEventCallback<double>((_, _, tags, _) =>
        {
            if (tags[0].Value is "approval_receipt" or "canvas_queue") observedStages.Enqueue(tags[0].Value!.ToString()!);
        });
        meter.Start();
        var service = new CanvasCollaborationService(db, canvas, configuration, wakeup: notifyApproval ? wakeup : null);
        using var worker = new CanvasCollaborationWorker(db, chat, null!, NullLogger<CanvasCollaborationWorker>.Instance, configuration, wakeup: wakeup);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        // In the notification case the interval exceeds the entire test deadline.
        var workerLoop = worker.RunAsync(notifyApproval ? TimeSpan.FromMinutes(1) : TimeSpan.FromMilliseconds(80), timeout.Token);
        try
        {
            var request = ApproveRequest(first, dependent);
            var run = await service.ApproveAsync(owner, canvasId, request, timeout.Token);
            Assert.Equal(run.Id, (await service.ApproveAsync(owner, canvasId, request, timeout.Token)).Id);
            await WaitForAsync(() => chat.Pending.ContainsKey("First"), timeout.Token);
            Assert.False(chat.Pending.ContainsKey("Dependent"));

            await chat.NotifyAsync("First", "provider_waiting");
            await WaitForAsync(() => Current().Tasks.Single(task => task.NodeId == first.Id).DeliveryStage == "waiting_provider", timeout.Token);
            await chat.NotifyAsync("First", "provider_request_started");
            await chat.NotifyAsync("First", "delivery_started");
            await WaitForAsync(() => Current().Tasks.Single(task => task.NodeId == first.Id).DeliveryStage == "started", timeout.Token);

            chat.Complete("First", "input for the next task");
            await WaitForAsync(() => chat.Pending.ContainsKey("Dependent"), timeout.Token);
            Parallel.For(0, 32, _ => wakeup.Notify());
            chat.Complete("Dependent", "finished");
            await WaitForAsync(() => Current().Status == "completed", timeout.Token);

            var events = service.ListEvents(owner, canvasId, 0, 100, run.Id).Events;
            var claims = events.Where(item => item.Kind == "task_claimed").ToArray();
            Assert.Equal([first.Id, dependent.Id], claims.Select(item => item.NodeId));
            Assert.Single(events, item => item.NodeId == first.Id && item.Kind == "task_provider_waiting");
            Assert.True(events.Single(item => item.Kind == "run_approved").Sequence < claims[0].Sequence);
            Assert.True(events.Single(item => item.Kind == "task_completed" && item.NodeId == first.Id).Sequence < claims[1].Sequence);
            Assert.Single(observedStages, stage => stage == "approval_receipt");
            Assert.Equal(2, observedStages.Count(stage => stage == "canvas_queue"));
        }
        finally
        {
            await timeout.CancelAsync();
            await workerLoop;
        }
    }

    [Fact]
    public async Task ApprovedParallelLimitQueuesIndependentTasksUntilTheSlotIsFree()
    {
        var first = AddNode("FirstParallel");
        var second = AddNode("SecondParallel");
        var approval = ApproveRequest(first, second) with { MaxParallelTasks = 1 };
        Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId, approval with { MaxParallelTasks = 0 }));
        var run = collaboration.Approve(owner, canvasId, approval);
        Assert.Equal(1, run.MaxParallelTasks);
        Assert.Equal(run.Id, collaboration.Approve(owner, canvasId, approval).Id);
        Assert.True(Assert.Throws<CanvasCollaborationException>(() =>
            collaboration.Approve(owner, canvasId, approval with { MaxParallelTasks = 2 })).IsConflict);

        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("FirstParallel"));
        Assert.Equal("pending", Current().Tasks.Single(task => task.NodeId == second.Id).Status);
        Assert.False(chat.Pending.ContainsKey("SecondParallel"));
        chat.Complete("FirstParallel", "first result");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("SecondParallel"));
        chat.Complete("SecondParallel", "second result");
        await AdvanceUntil(worker, () => Current().Status == "completed");
    }

    [Fact]
    public async Task SameAccountSharesCanvasAndProviderSlotsAcrossRuns()
    {
        configuration["WorkCanvas:MaxConcurrentTasksPerUser"] = "2";
        configuration["Codex:MaxSessionsPerUser"] = "1";
        var otherCanvas = canvas.Create(owner, new() { Name = "Second canvas" }).Id;
        var firstCodex = AddNode("FirstCodex");
        var firstDefault = AddNode("FirstDefault", agent: "default");
        var nextCodex = AddNode("NextCodex", otherCanvas);
        var nextDefault = AddNode("NextDefault", otherCanvas, "default");
        collaboration.Approve(owner, canvasId, ApproveRequest(firstCodex, firstDefault));
        collaboration.Approve(owner, otherCanvas, ApproveRequest(nextCodex, nextDefault));

        var capacity = new CanvasDispatchCapacity(configuration);
        using var worker = Worker(capacity);
        CanvasCollaborationRun NextRun() => Assert.Single(collaboration.List(owner, otherCanvas));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("FirstCodex") && chat.Pending.ContainsKey("FirstDefault"));
        Assert.All(NextRun().Tasks, task => Assert.Equal("pending", task.Status));
        Assert.Equal(2, capacity.ForUser(owner.Id).InUse);
        Assert.Equal(1, capacity.ForUser(owner.Id).CodexLimit);
        Assert.Equal(0, capacity.ForUser("other-owner").InUse);

        chat.Complete("FirstDefault", "slot released");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("NextDefault"));
        Assert.False(chat.Pending.ContainsKey("NextCodex"));
        Assert.Equal("pending", NextRun().Tasks.Single(task => task.NodeId == nextCodex.Id).Status);

        chat.Complete("FirstCodex", "provider slot released");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("NextCodex"));
        Assert.Equal(2, capacity.ForUser(owner.Id).InUse);
        chat.Complete("NextCodex", "finished");
        chat.Complete("NextDefault", "finished");
        await AdvanceUntil(worker, () => Current().Status == "completed" && NextRun().Status == "completed");
        Assert.Equal(0, capacity.ForUser(owner.Id).InUse);
    }

    [Fact]
    public async Task BrowserSlotReleaseWakesCanvasDispatchWithoutClaimingWhileTheProviderIsFull()
    {
        configuration["Codex:MaxSessionsPerUser"] = "1";
        var wakeup = new CanvasCollaborationWakeup();
        var providers = new AgentProviderSessionCapacity(wakeup);
        var capacity = new CanvasDispatchCapacity(configuration, providers);
        using var browser = providers.Codex.Acquire(owner.Id, "ordinary-session", 1);
        var node = AddNode("WaitForCodex");
        var service = new CanvasCollaborationService(db, canvas, configuration, wakeup: wakeup);
        var run = service.Approve(owner, canvasId, ApproveRequest(node));
        using var worker = new CanvasCollaborationWorker(db, chat, null!, NullLogger<CanvasCollaborationWorker>.Instance,
            configuration, wakeup: wakeup, capacity: capacity);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        await worker.PollAsync(timeout.Token);
        Assert.Equal("pending", Current().Tasks[0].Status);
        Assert.Equal(1, capacity.ForUser(owner.Id).CodexChatSessions);
        Assert.Equal(0, capacity.ForUser("other-owner").CodexChatSessions);
        Assert.DoesNotContain(service.ListEvents(owner, canvasId, 0, 100, run.Id).Events, item => item.Kind == "task_claimed");

        var workerLoop = worker.RunAsync(TimeSpan.FromMinutes(1), timeout.Token);
        try
        {
            browser.Dispose();
            await WaitForAsync(() => chat.Pending.ContainsKey("WaitForCodex"), timeout.Token);
            var request = chat.Pending["WaitForCodex"].Request;
            Assert.Equal(0, capacity.ForUser(owner.Id).CodexChatSessions);
            CanvasCollaborationService.RequireProviderAdmission(db, request);
            db.Updateable<AiChatSession>().SetColumns(row => row.IsArchived == true).Where(row => row.Id == node.SessionId).ExecuteCommand();
            Assert.Throws<UnauthorizedAccessException>(() => CanvasCollaborationService.RequireProviderAdmission(db, request));
            db.Updateable<AiChatSession>().SetColumns(row => row.IsArchived == false).Where(row => row.Id == node.SessionId).ExecuteCommand();
            chat.Complete("WaitForCodex", "completed");
            await WaitForAsync(() => Current().Status == "completed", timeout.Token);
            Assert.Single(service.ListEvents(owner, canvasId, 0, 100, run.Id).Events, item => item.Kind == "task_claimed");
        }
        finally
        {
            await timeout.CancelAsync();
            await workerLoop;
        }
    }

    [Fact]
    public async Task NativeCodexCanvasAttemptsExecuteInParallelAndReleaseTheirRuntimeSlots()
    {
        var root = Directory.CreateTempSubdirectory("canvas-codex-app-server-");
        try
        {
            var project = RegisterRepositoryProject(root.FullName);
            configuration["Codex:Command"] = WriteCodexAppServerFixture(root.FullName);
            configuration["Codex:MaxSessionsPerUser"] = "2";
            using var codex = new CodexChatService(db, configuration, new FixtureCodexPolicy(native: true), null!);
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var release = Path.Combine(root.FullName, "release.mark");
            var waitingNode = AddNode("native-at-capacity");
            var revokedNode = AddNode("native-revoked");
            var waitingSessions = new[] { waitingNode.SessionId, revokedNode.SessionId };
            db.Updateable<AiChatSession>().SetColumns(item => item.CodeProjectId == project).Where(item => waitingSessions.Contains(item.Id)).ExecuteCommand();
            var waitingRun = collaboration.Approve(owner, canvasId, ApproveRequest(waitingNode, revokedNode));
            var waitingRow = db.Queryable<AiWorkCanvasCollaboration>().InSingle(waitingRun.Id);
            var plan = CanvasCollaborationService.ReadPlan(waitingRow);
            foreach (var step in plan.Steps) step.Status = "running";
            Assert.True(CanvasCollaborationService.Save(db, waitingRow, plan, "running"));

            await codex.HeartbeatAsync(owner, new() { CodeProjectId = project, ClientRuntimeId = "browser-first" }, timeout.Token);
            await codex.HeartbeatAsync(owner, new() { CodeProjectId = project, ClientRuntimeId = "browser-second" }, timeout.Token);

            Task<ChatCompleteResponse> Start(string session, bool canvas = true, AgentStreamEventHandler? onEvent = null,
                CancellationToken? token = null, string? commandId = null) => codex.CompleteAsync(new()
            {
                Message = "Fixture request", CodeProjectId = project, SessionId = session, RuntimeUserId = owner.Id,
                Agent = "codex", ClientRuntimeId = canvas ? "canvas-collaboration" : "browser-first",
                CommandId = commandId ?? (canvas ? ChatCommandStore.CanvasCollaborationCommandPrefix : "") + Guid.NewGuid().ToString("N"),
            }, onEvent, token ?? timeout.Token);

            var first = Start("native-first");
            var second = Start("native-second");
            Task<ChatCompleteResponse>? waitingTurn = null;
            Task<ChatCompleteResponse>? revokedTurn = null;
            static AgentStreamEventHandler SignalWait(TaskCompletionSource signal) => (item, _) =>
            {
                if (item.Type == "provider_waiting") signal.TrySetResult();
                return Task.CompletedTask;
            };
            try
            {
                await WaitForAsync(() => first.IsCompleted || second.IsCompleted || root.GetFiles("started-*.mark").Length == 2, timeout.Token);
                if (first.IsCompleted) await first;
                if (second.IsCompleted) await second;
                Assert.Equal(2, root.GetFiles("started-*.mark").Length);
                Assert.False(first.IsCompleted);
                Assert.False(second.IsCompleted);
                var error = await Assert.ThrowsAsync<CodexDiagnosticException>(() => Start("ordinary-at-capacity", canvas: false));
                Assert.Equal("codex_session_busy", error.Code);
                var waiting = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                waitingTurn = Start(waitingNode.SessionId!, onEvent: SignalWait(waiting), commandId: plan.Steps[0].CommandId);
                await waiting.Task.WaitAsync(timeout.Token);
                Assert.False(waitingTurn.IsCompleted);
                using var cancel = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token);
                var waitingToCancel = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                var cancelled = Start("native-cancelled", onEvent: SignalWait(waitingToCancel), token: cancel.Token);
                await waitingToCancel.Task.WaitAsync(timeout.Token);
                await cancel.CancelAsync();
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelled);
                var waitingToRecheck = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                revokedTurn = Start(revokedNode.SessionId!, onEvent: SignalWait(waitingToRecheck), commandId: plan.Steps[1].CommandId);
                await waitingToRecheck.Task.WaitAsync(timeout.Token);
                db.Updateable<AiChatSession>().SetColumns(item => item.IsArchived == true).Where(item => item.Id == revokedNode.SessionId).ExecuteCommand();
                Assert.Equal(2, root.GetFiles("started-*.mark").Length);
            }
            finally
            {
                File.WriteAllText(release, "");
                await Task.WhenAll(first, second);
                if (waitingTurn != null) Assert.Equal("fixture response", (await waitingTurn).Content);
                if (revokedTurn != null)
                    Assert.Equal("codex_access_denied", (await Assert.ThrowsAsync<CodexDiagnosticException>(() => revokedTurn)).Code);
            }
            Assert.Equal("fixture response", (await first).Content);
            Assert.Equal("fixture response", (await second).Content);
            Assert.Equal("fixture response", (await Start("native-next")).Content);
            File.WriteAllText(Path.Combine(root.FullName, "empty-answer.mark"), "");
            Assert.Empty((await Start("native-empty-answer")).Content);
        }
        finally
        {
            DeleteRepositoryFixture(root);
        }
    }

    [Fact]
    public async Task MaterialRevisionsPreserveClaimedSnapshotsAndChangeOnlyLaterClaims()
    {
        db.CodeFirst.InitTables(typeof(AiProjectTask), typeof(AiWorkCanvasMaterialTurn), typeof(AiWorkCanvasMaterialRevision));
        materialService = new(db, null!);
        var service = new CanvasCollaborationService(db, canvas, configuration, materialService);
        var destination = AddTaskProject("material-revision-destination");
        var source = AddTaskProject("material-revision-source");
        var first = AddNode("MaterialVersionOne");
        var second = AddNode("MaterialVersionTwo");
        var third = AddNode("MaterialVersionThree");
        Link(first, second);
        Link(second, third);
        string[] sessions = [first.SessionId!, second.SessionId!, third.SessionId!];
        db.Updateable<AiChatSession>().SetColumns(row => row.CodeProjectId == destination).Where(row => sessions.Contains(row.Id)).ExecuteCommand();
        var taskId = InsertProjectTask(source, owner.Id, "Source task");
        var reference = new CanvasMaterialReference("task", taskId.ToString(), source);
        var original = await materialService.PreviewAsync(owner, canvasId, reference, default);
        var approval = ApproveRequest(first, second, third) with { Materials = [original.Reference] };
        var run = service.Approve(owner, canvasId, approval);
        Assert.Equal(1, run.MaterialsVersion);
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("MaterialVersionOne"));
        var firstRequest = chat.Pending["MaterialVersionOne"].Request;
        service.Change(owner, canvasId, run.Id, new(Current().Version, "pause", null));

        db.Updateable<AiProjectTask>().SetColumns(item => item.Description == "Revised source details")
            .Where(item => item.Id == taskId).ExecuteCommand();
        var updated = await materialService.PreviewAsync(owner, canvasId, reference, default);
        var revision = new CanvasMaterialRevisionRequest(Guid.NewGuid().ToString("N"), 1, [updated.Reference]);
        await Assert.ThrowsAsync<CanvasCollaborationException>(() => service.ReviseMaterialsAsync(
            new("other-owner", "other"), canvasId, run.Id, revision, default));

        db.Ado.ExecuteCommand("""
            CREATE TRIGGER fail_material_revision BEFORE INSERT ON ai_work_canvas_material_revision
            BEGIN SELECT RAISE(ABORT, 'fixture archive write failure'); END
            """);
        var failure = await Assert.ThrowsAnyAsync<Exception>(() => service.ReviseMaterialsAsync(owner, canvasId, run.Id, revision, default));
        Assert.Contains("fixture archive write failure", failure.Message);
        Assert.Equal(1, Current().MaterialsVersion);
        Assert.DoesNotContain(service.ListEvents(owner, canvasId, 0, 100, run.Id).Events, item => item.Kind == "run_materials_revised");
        db.Ado.ExecuteCommand("DROP TRIGGER fail_material_revision");

        var secondVersion = await service.ReviseMaterialsAsync(owner, canvasId, run.Id, revision, default);
        Assert.Equal(2, secondVersion.MaterialsVersion);
        Assert.Equal(1, secondVersion.Tasks[0].MaterialsVersion);
        Assert.Null(secondVersion.Tasks[1].MaterialsVersion);
        Assert.Equal(secondVersion.Version, (await service.ReviseMaterialsAsync(owner, canvasId, run.Id, revision, default)).Version);
        Assert.True((await Assert.ThrowsAsync<CanvasCollaborationException>(() => service.ReviseMaterialsAsync(owner, canvasId, run.Id,
            revision with { Materials = [] }, default))).IsConflict);
        Assert.True((await Assert.ThrowsAsync<CanvasCollaborationException>(() => service.ReviseMaterialsAsync(owner, canvasId, run.Id,
            revision with { CommandId = Guid.NewGuid().ToString("N"), Materials = [] }, default))).IsConflict);
        Assert.Contains("Source task details", materialService.ResolveForExecution(owner, firstRequest)!.Context);
        Assert.DoesNotContain("Revised source details", materialService.ResolveForExecution(owner, firstRequest)!.Context);

        var followup = new CanvasFollowupRequest(Guid.NewGuid().ToString("N"), 1, "queue", "Verify the initial materials.");
        service.SubmitFollowup(owner, canvasId, run.Id, first.Id, followup);
        chat.Complete("MaterialVersionOne", "first response");
        await AdvanceUntil(worker, () => Current().Tasks[0].Status == "completed");
        Assert.False(chat.Pending.ContainsKey("MaterialVersionTwo"));
        service.Change(owner, canvasId, run.Id, new(Current().Version, "resume", null));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("MaterialVersionTwo") && chat.Pending.ContainsKey("MaterialVersionOne"));
        var followupRequest = chat.Pending["MaterialVersionOne"].Request;
        Assert.Equal("queue", followupRequest.DeliveryIntent);
        Assert.Contains("Source task details", materialService.ResolveForExecution(owner, followupRequest)!.Context);
        Assert.DoesNotContain("Revised source details", materialService.ResolveForExecution(owner, followupRequest)!.Context);
        chat.Complete("MaterialVersionOne", "followup response");
        var secondRequest = chat.Pending["MaterialVersionTwo"].Request;

        var removed = await service.ReviseMaterialsAsync(owner, canvasId, run.Id,
            new(Guid.NewGuid().ToString("N"), 2, []), default);
        Assert.Equal(3, removed.MaterialsVersion);
        Assert.Null(removed.Materials);
        Assert.Equal(2, removed.Tasks[1].MaterialsVersion);
        Assert.Contains("Revised source details", materialService.ResolveForExecution(owner, secondRequest)!.Context);
        Assert.Equal(original.Reference, Assert.Single(materialService.ListVersion(owner, canvasId, run.Id, 1)).Reference);
        Assert.Equal(updated.Reference, Assert.Single(materialService.ListVersion(owner, canvasId, run.Id, 2)).Reference);
        Assert.Empty(materialService.ListVersion(owner, canvasId, run.Id, 3));
        Assert.Equal(original.Text, materialService.ReadFrozen(owner, canvasId, run.Id, original.Reference.SnapshotSha256!).Text);
        Assert.Equal(updated.Text, materialService.ReadFrozen(owner, canvasId, run.Id, updated.Reference.SnapshotSha256!).Text);

        db.Deleteable<AiUserCodeProject>().Where(item => item.UserId == owner.Id && item.CodeProjectId == source).ExecuteCommand();
        Assert.Throws<CanvasCollaborationException>(() => materialService.ResolveForExecution(owner, secondRequest));
        Assert.Throws<CanvasCollaborationException>(() => materialService.ListVersion(owner, canvasId, run.Id, 1));
        Assert.Throws<CanvasCollaborationException>(() => materialService.ReadFrozen(owner, canvasId, run.Id, original.Reference.SnapshotSha256!));
        chat.Complete("MaterialVersionTwo", "second response");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("MaterialVersionThree"));
        Assert.Null(materialService.ResolveForExecution(owner, chat.Pending["MaterialVersionThree"].Request));
        chat.Complete("MaterialVersionThree", "third response");
        await AdvanceUntil(worker, () => Current().Status == "completed");

        var reopened = new CanvasCollaborationService(db, new WorkCanvasService(db), configuration);
        Assert.Equal(3, Assert.Single(reopened.List(owner, canvasId)).MaterialsVersion);
        var events = reopened.ListEvents(owner, canvasId, 0, 100, run.Id).Events;
        Assert.Equal([1, 2, 3], events.Where(item => item.Kind == "task_claimed").Select(item => item.MaterialsVersion!.Value));
        Assert.Equal([2, 3], events.Where(item => item.Kind == "run_materials_revised").Select(item => item.MaterialsVersion!.Value));
    }

    [Fact]
    public async Task GoalRevisionsAreVersionedAndApplyOnlyToNewClaimsWithinTheApprovedPlan()
    {
        var first = AddNode("AlreadyClaimed");
        var next = AddNode("PendingReview");
        Link(first, next);
        var project = AddTaskProject("goal-revisions");
        db.Updateable<AiChatSession>().SetColumns(session => session.CodeProjectId == project)
            .Where(session => session.Id == first.SessionId || session.Id == next.SessionId).ExecuteCommand();
        var approval = ApproveRequest(first, next) with { Acceptance = "Keep the approved test criteria." };
        var original = collaboration.Approve(owner, canvasId, approval);
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("AlreadyClaimed"));
        var originalPrompt = chat.Pending["AlreadyClaimed"].Request.Message;
        collaboration.Change(owner, canvasId, original.Id, new(Current().Version, "pause", null));

        var request = new CanvasGoalRevisionRequest(Guid.NewGuid().ToString("N"), 1, "Prioritize the work order validation.");
        Assert.Throws<CanvasCollaborationException>(() => collaboration.ReviseGoal(new("other-owner", "other"), canvasId, original.Id, request));
        var revision = collaboration.ReviseGoal(owner, canvasId, original.Id, request);
        Assert.Equal(2, revision.GoalVersion);
        Assert.Equal(request.Text, revision.Goal);
        Assert.Equal(approval.Acceptance, revision.Acceptance);
        Assert.Equal(original.Tasks[1].DependsOn, revision.Tasks[1].DependsOn);
        Assert.Equal(original.Tasks[1].Instruction, revision.Tasks[1].Instruction);
        Assert.Equal(originalPrompt, chat.Pending["AlreadyClaimed"].Request.Message);
        Assert.DoesNotContain(request.Text, originalPrompt);
        Assert.Equal(revision.Version, collaboration.ReviseGoal(owner, canvasId, original.Id, request).Version);
        Assert.True(Assert.Throws<CanvasCollaborationException>(() => collaboration.ReviseGoal(owner, canvasId, original.Id,
            request with { Text = "Different revision." })).IsConflict);
        Assert.True(Assert.Throws<CanvasCollaborationException>(() => collaboration.ReviseGoal(owner, canvasId, original.Id,
            request with { CommandId = Guid.NewGuid().ToString("N"), Text = "Stale revision." })).IsConflict);

        chat.Complete("AlreadyClaimed", "original result");
        await AdvanceUntil(worker, () => Current().Tasks[0].Status == "completed");
        Assert.False(chat.Pending.ContainsKey("PendingReview"));
        collaboration.Change(owner, canvasId, original.Id, new(Current().Version, "resume", null));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("PendingReview"));
        var newPrompt = chat.Pending["PendingReview"].Request.Message;
        Assert.Contains(request.Text, newPrompt);
        Assert.Contains(approval.Acceptance, newPrompt);
        Assert.Contains("original result", newPrompt);
        Assert.True(Assert.Throws<CanvasCollaborationException>(() => collaboration.ReviseGoal(owner, canvasId, original.Id,
            new(Guid.NewGuid().ToString("N"), 2, "No pending task remains."))).IsConflict);
        chat.Complete("PendingReview", "validated");
        await AdvanceUntil(worker, () => Current().Status == "completed");

        var reopened = new CanvasCollaborationService(db, new WorkCanvasService(db), configuration);
        Assert.Equal(request.Text, Assert.Single(reopened.List(owner, canvasId)).Goal);
        var events = reopened.ListEvents(owner, canvasId, 0, 100, original.Id).Events;
        var published = Assert.Single(events, item => item.Kind == "run_goal_revised");
        var claims = events.Where(item => item.Kind == "task_claimed").ToArray();
        Assert.Equal([1, 2], claims.Select(item => item.GoalVersion!.Value));
        Assert.True(claims[0].Sequence < published.Sequence && published.Sequence < claims[1].Sequence);
        Assert.Equal(request.Text, published.GoalRevision?.Text);
        db.Deleteable<AiUserCodeProject>().Where(row => row.UserId == owner.Id && row.CodeProjectId == project).ExecuteCommand();
        Assert.Equal(original.Goal, Assert.Single(reopened.List(owner, canvasId)).Goal);
        Assert.Null(reopened.ListEvents(owner, canvasId, 0, 100, original.Id).Events.Single(item => item.Kind == "run_goal_revised").GoalRevision);
    }

    [Fact]
    public async Task DelegatedLeadCanAddAPrerequisiteBeforeClaimAndOtherAgentsCannotChangeDependencies()
    {
        var lead = AddNode("ReviewLead");
        var independent = AddNode("ParallelReview");
        var dependent = AddNode("Summarize");
        Link(lead, dependent);
        var request = ApproveRequest(lead, independent, dependent);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId,
            request with { DependencyLeadNodeId = "not-approved" }));
        var run = collaboration.Approve(owner, canvasId, request with { DependencyLeadNodeId = lead.Id });
        Assert.Equal(lead.Id, run.DependencyLeadNodeId);
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("ReviewLead") && chat.Pending.ContainsKey("ParallelReview"));
        Assert.Contains("task_dependencies", chat.Pending["ReviewLead"].Request.Message);
        Assert.DoesNotContain("task_dependencies", chat.Pending["ParallelReview"].Request.Message);

        chat.Complete("ReviewLead", WithAgentReport("Lead review summary", new
        {
            task_dependencies = new[] { new { node_id = dependent.Id, add_depends_on = new[] { independent.Id }, agent = "unapproved", instruction = "Override instruction" } },
        }));
        await AdvanceUntil(worker, () => Current().HasDependencyAdjustments);
        var pending = Current().Tasks.Single(task => task.NodeId == dependent.Id);
        Assert.Equal(new[] { lead.Id, independent.Id }, pending.DependsOn);
        Assert.Equal("pending", pending.Status);
        Assert.Equal("codex", pending.Agent);
        Assert.Equal("Review inputs.", pending.Instruction);
        Assert.False(chat.Pending.ContainsKey("Summarize"));

        chat.Complete("ParallelReview", WithAgentReport("Parallel review summary", new
        {
            task_dependencies = new[] { new { node_id = dependent.Id, add_depends_on = new[] { dependent.Id } } },
        }));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Summarize"));
        var execution = chat.Pending["Summarize"].Request.Message;
        Assert.Contains("Lead review summary", execution);
        Assert.Contains("Parallel review summary", execution);
        Assert.DoesNotContain("Override instruction", execution);
        var events = collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events;
        var added = Assert.Single(events, item => item.Kind == "task_dependencies_added");
        Assert.DoesNotContain(events, item => item.Kind == "task_dependency_change_rejected");
        Assert.Equal(dependent.Id, added.NodeId);
        Assert.Equal(lead.Id, added.DependencyChange!.LeadNodeId);
        Assert.Equal(independent.Id, Assert.Single(added.DependencyChange.Added).NodeId);
        Assert.True(added.Sequence < events.Single(item => item.Kind == "task_claimed" && item.NodeId == dependent.Id).Sequence);
        chat.Complete("Summarize", "done");
        await AdvanceUntil(worker, () => Current().Status == "completed");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task InvalidLeadAdjustmentsAreRejectedAsABatchWithoutChangingTheApprovedGraph(bool targetAlreadyClaimed)
    {
        var lead = AddNode("DependencyLead");
        var independent = AddNode("ActiveReview");
        var first = AddNode("FirstPending");
        var second = AddNode("SecondPending");
        Link(lead, first);
        Link(first, second);
        var run = collaboration.Approve(owner, canvasId,
            ApproveRequest(lead, independent, first, second) with { DependencyLeadNodeId = lead.Id });
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("DependencyLead") && chat.Pending.ContainsKey("ActiveReview"));
        collaboration.Change(owner, canvasId, run.Id, new(Current().Version, "pause", null));
        var invalid = targetAlreadyClaimed ? new { node_id = independent.Id, add_depends_on = new[] { second.Id } }
            : new { node_id = first.Id, add_depends_on = new[] { second.Id } };
        chat.Complete("DependencyLead", WithAgentReport("Reviewed the graph", new
        {
            task_dependencies = new[] { new { node_id = second.Id, add_depends_on = new[] { independent.Id } }, invalid },
        }));
        await AdvanceUntil(worker, () => Current().Tasks.Single(task => task.NodeId == lead.Id).Status == "completed");
        Assert.False(Current().HasDependencyAdjustments);
        Assert.Equal(lead.Id, Assert.Single(Current().Tasks.Single(task => task.NodeId == first.Id).DependsOn));
        Assert.Equal(first.Id, Assert.Single(Current().Tasks.Single(task => task.NodeId == second.Id).DependsOn));
        var rejected = Assert.Single(collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events, item => item.Kind == "task_dependency_change_rejected");
        Assert.Contains(targetAlreadyClaimed ? "尚未领取" : "循环依赖", rejected.DependencyChange!.Reason);
        Assert.Equal(lead.Id, rejected.DependencyChange.LeadNodeId);
        chat.Complete("ActiveReview", "checked");
        await AdvanceUntil(worker, () => Current().Tasks.Single(task => task.NodeId == independent.Id).Status == "completed");
    }

    [Fact]
    public async Task ReassignmentWaitsForTheOldAttemptAndAtomicallyBindsTheSameNodeToANewSession()
    {
        var target = AddNode("ReassignTarget");
        var independent = AddNode("Independent");
        var dependent = AddNode("Dependent");
        var project = AddTaskProject("reassignment-project");
        db.Updateable<AiChatSession>().SetColumns(row => row.CodeProjectId == project).Where(row => row.UserId == owner.Id).ExecuteCommand();
        canvas.UpdateNode(owner, canvasId, target.Id, new() { Agent = "codex", Role = "Review code", Skills = ["review"], ModelId = "old-model" });
        Link(target, dependent);
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(target, independent, dependent));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("ReassignTarget") && chat.Pending.ContainsKey("Independent"));
        var commandId = chat.Pending["ReassignTarget"].Request.CommandId;
        var request = new CanvasTaskReassignment(Guid.NewGuid().ToString("N"), 1, "default");
        Assert.Throws<CanvasCollaborationException>(() => collaboration.ReassignTask(owner, canvasId, run.Id, target.Id, request));
        Assert.Equal(3, db.Queryable<AiChatSession>().Count());
        var paused = collaboration.Change(owner, canvasId, run.Id, new(Current().Version, "pause", null));
        collaboration.Change(owner, canvasId, run.Id, new(paused.Version, "stop_task", target.Id, 1));
        await AdvanceUntil(worker, () => Current().Tasks.Single(task => task.NodeId == target.Id).Status == "stopped");

        var originalVersion = canvas.Get(owner, canvasId)!.Version;
        Assert.Throws<CanvasCollaborationException>(() => collaboration.ReassignTask(owner, canvasId, run.Id, target.Id,
            request with { WriteRepositoryId = 999 }));
        db.Ado.ExecuteCommand("CREATE TRIGGER reject_reassignment BEFORE UPDATE OF ChatSessionId ON ai_work_canvas_node BEGIN SELECT RAISE(ABORT, 'fixture'); END;");
        Assert.ThrowsAny<Exception>(() => collaboration.ReassignTask(owner, canvasId, run.Id, target.Id, request));
        Assert.Equal(3, db.Queryable<AiChatSession>().Count());
        Assert.Equal(originalVersion, canvas.Get(owner, canvasId)!.Version);
        Assert.Equal(target.SessionId, Current().Tasks.Single(task => task.NodeId == target.Id).SessionId);
        Assert.DoesNotContain(collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events, item => item.Kind == "task_reassigned");
        db.Ado.ExecuteCommand("DROP TRIGGER reject_reassignment;");

        var updated = collaboration.ReassignTask(owner, canvasId, run.Id, target.Id, request);
        Assert.Equal("paused", updated.Status);
        Assert.Equal(run.Id, updated.Id);
        var current = updated.Tasks.Single(task => task.NodeId == target.Id);
        Assert.Equal("default", current.Agent);
        Assert.NotEqual(target.SessionId, current.SessionId);
        Assert.Equal(2, current.Attempt);
        Assert.Equal("pending", current.Status);
        var old = Assert.Single(current.PreviousAttempts!);
        Assert.Equal((1, "stopped", "codex", target.SessionId), (old.Attempt, old.Status, old.Agent, old.SessionId));
        var snapshot = canvas.Get(owner, canvasId)!;
        var rebound = snapshot.Nodes.Single(node => node.Id == target.Id);
        Assert.Equal(originalVersion + 1, snapshot.Version);
        Assert.Equal(current.SessionId, rebound.SessionId);
        Assert.Equal("Review code", rebound.Role);
        Assert.Equal(["review"], rebound.Skills);
        Assert.Null(rebound.ModelId);
        Assert.Equal("default", rebound.Agent);
        Assert.True(db.Queryable<AiChatSession>().Any(session => session.Id == target.SessionId && !session.IsDeleted));
        Assert.True(chat.Pending.ContainsKey("Independent"));
        Assert.False(chat.Pending.ContainsKey(current.SessionId));
        Assert.Equal(current.SessionId, collaboration.ReassignTask(owner, canvasId, run.Id, target.Id, request).Tasks.Single(task => task.NodeId == target.Id).SessionId);
        Assert.Equal(4, db.Queryable<AiChatSession>().Count());

        collaboration.Change(owner, canvasId, run.Id, new(Current().Version, "resume", null));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(current.SessionId));
        var execution = chat.Pending[current.SessionId].Request;
        Assert.Null(execution.Agent);
        Assert.Null(execution.CodexModelId);
        Assert.NotEqual(commandId, execution.CommandId);
        chat.Complete(current.SessionId, "Replacement output");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Dependent"));
        Assert.Contains("Replacement output", chat.Pending["Dependent"].Request.Message);
        chat.Complete("Independent", "done");
        chat.Complete("Dependent", "done");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        Assert.Single(collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events, item => item.Kind == "task_reassigned");
    }

    [Fact]
    public void ReassignmentDoesNotTakeANodeFromAnotherActiveRunOrAnUncertainAttempt()
    {
        var node = AddNode("SharedNode");
        var prior = collaboration.Approve(owner, canvasId, ApproveRequest(node));
        var other = collaboration.Approve(owner, canvasId, ApproveRequest(node));
        var request = new CanvasTaskReassignment(Guid.NewGuid().ToString("N"), 1, "codex");
        Assert.Throws<CanvasCollaborationException>(() => collaboration.ReassignTask(owner, canvasId, prior.Id, node.Id, request));
        Assert.Equal(node.SessionId, canvas.Get(owner, canvasId)!.Nodes.Single().SessionId);
        var row = db.Queryable<AiWorkCanvasCollaboration>().InSingle(other.Id);
        var plan = CanvasCollaborationService.ReadPlan(row);
        plan.Steps[0].Status = "completed";
        plan.Followups.Add(new("followup", "bound-command", node.Id, plan.Steps[0].CommandId, 1, "queue", "Continue original session"));
        Assert.True(CanvasCollaborationService.Save(db, row, plan, "paused"));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.ReassignTask(owner, canvasId, prior.Id, node.Id, request));
        plan.Steps[0].Status = "uncertain";
        Assert.True(CanvasCollaborationService.Save(db, row, plan, "uncertain"));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.ReassignTask(owner, canvasId, other.Id, node.Id, request));
        Assert.Equal(1, db.Queryable<AiChatSession>().Count());
    }

    [Fact]
    public async Task ApprovalCanExtendARunAwaitingAcceptanceButCannotReopenAnAcceptedRun()
    {
        var source = AddNode("ReadyToReview");
        var project = AddTaskProject("accepted-run-subtasks");
        db.Updateable<AiChatSession>().SetColumns(row => row.CodeProjectId == project).Where(row => row.Id == source.SessionId).ExecuteCommand();
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(source));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("ReadyToReview"));
        chat.Complete("ReadyToReview", """
            Work reviewed.
            ```canvas-events
            {"proposed_tasks":[{"title":"First follow-on","instruction":"Check one more route"},{"title":"Second follow-on","instruction":"Check related routes"}]}
            ```
            """);
        await AdvanceUntil(worker, () => Current().Status == "completed");
        var before = Current();
        var request = new CanvasSubtaskDecision(Guid.NewGuid().ToString("N"), "approve");
        var reopened = collaboration.DecideSubtask(owner, canvasId, run.Id, before.SubtaskProposals![0].Id, request);
        Assert.Equal("running", reopened.Status);
        var next = Assert.Single(reopened.Tasks, task => task.NodeId != source.Id);
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(next.SessionId));
        chat.Complete(next.SessionId, "Additional route checked");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        collaboration.Change(owner, canvasId, run.Id, new(Current().Version, "accept", null));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.DecideSubtask(owner, canvasId, run.Id, before.SubtaskProposals[1].Id,
            request with { CommandId = Guid.NewGuid().ToString("N") }));
        Assert.Equal("pending", Current().SubtaskProposals![1].Status);
        Assert.Equal(2, Current().Tasks.Count);
        Assert.Equal("accepted", Current().Status);
    }

    [Fact]
    public async Task SuggestedSubtaskOnlyCreatesAnEditedNodeAfterApprovalAndKeepsPausedDependencies()
    {
        var source = AddNode("Proposer");
        var sibling = AddNode("SecondInput");
        var project = AddTaskProject("subtask-project");
        db.Updateable<AiChatSession>().SetColumns(row => row.CodeProjectId == project)
            .Where(row => row.Id == source.SessionId || row.Id == sibling.SessionId).ExecuteCommand();
        var approved = collaboration.Approve(owner, canvasId, ApproveRequest(source, sibling));
        var originalVersion = canvas.Get(owner, canvasId)!.Version;
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Proposer") && chat.Pending.ContainsKey("SecondInput"));
        Assert.Contains("proposed_tasks", chat.Pending["Proposer"].Request.Message);
        chat.Complete("Proposer", """
            Compared the two branches.
            ```canvas-events
            {"proposed_tasks":[{"title":"Review records","instruction":"Check recent records","expected_deliverable":"Draft record list","agent":"codebuddy","write_repository_id":999},
                               {"title":"Review inputs","instruction":"Check historic inputs"}]}
            ```
            """);
        await AdvanceUntil(worker, () => Current().SubtaskProposals is { Count: 2 });
        Assert.Equal(2, Current().Tasks.Count);
        Assert.Equal(originalVersion, canvas.Get(owner, canvasId)!.Version);
        Assert.Equal(2, db.Queryable<AiChatSession>().Count());
        Assert.False(chat.Pending.ContainsKey("Review records"));
        var proposal = Current().SubtaskProposals![0];
        Assert.Equal(source.Id, proposal.SourceNodeId);
        Assert.Equal(1, proposal.SourceAttempt);
        Assert.Equal("Draft record list", proposal.ExpectedDeliverable);
        var rejected = Current().SubtaskProposals![1];
        var dismiss = new CanvasSubtaskDecision(Guid.NewGuid().ToString("N"), "dismiss");
        Assert.Equal("dismissed", collaboration.DecideSubtask(owner, canvasId, approved.Id, rejected.Id, dismiss).SubtaskProposals![1].Status);
        Assert.Equal("dismissed", collaboration.DecideSubtask(owner, canvasId, approved.Id, rejected.Id, dismiss).SubtaskProposals![1].Status);
        collaboration.Change(owner, canvasId, approved.Id, new(Current().Version, "pause", null));

        var approval = new CanvasSubtaskDecision(Guid.NewGuid().ToString("N"), "approve", "Review narrowed records",
            "Check only the selected read-only scope", "codex", [sibling.Id], ExpectedDeliverable: "  Markdown exception table  ");
        Assert.Throws<CanvasCollaborationException>(() => collaboration.DecideSubtask(owner, canvasId, approved.Id, proposal.Id,
            approval with { DependsOn = ["outside-run"] }));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.DecideSubtask(owner, canvasId, approved.Id, proposal.Id,
            approval with { WriteRepositoryId = 999 }));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.DecideSubtask(new("outside", "outside"), canvasId, approved.Id, proposal.Id, approval));
        db.Ado.ExecuteCommand("CREATE TRIGGER reject_subtask_node BEFORE INSERT ON ai_work_canvas_node BEGIN SELECT RAISE(ABORT, 'fixture'); END;");
        Assert.ThrowsAny<Exception>(() => collaboration.DecideSubtask(owner, canvasId, approved.Id, proposal.Id, approval));
        Assert.Equal(2, db.Queryable<AiChatSession>().Count());
        Assert.Equal(2, Current().Tasks.Count);
        Assert.Equal("pending", Current().SubtaskProposals![0].Status);
        Assert.DoesNotContain(collaboration.ListEvents(owner, canvasId, 0, 100, approved.Id).Events, item => item.Kind == "subtask_approved");
        db.Ado.ExecuteCommand("DROP TRIGGER reject_subtask_node;");

        var updated = collaboration.DecideSubtask(owner, canvasId, approved.Id, proposal.Id, approval);
        Assert.Equal("paused", updated.Status);
        Assert.Equal(approved.Id, updated.Id);
        var actual = Assert.Single(updated.Tasks, task => task.NodeId == updated.SubtaskProposals![0].ApprovedNodeId);
        Assert.Equal("Review narrowed records", actual.Title);
        Assert.Equal("Check only the selected read-only scope", actual.Instruction);
        Assert.Equal("Markdown exception table", actual.ExpectedDeliverable);
        Assert.Equal("pending", actual.Status);
        Assert.Equal([sibling.Id, source.Id], actual.DependsOn);
        Assert.Null(actual.WriteRepositoryId);
        Assert.Equal(actual.NodeId, collaboration.DecideSubtask(owner, canvasId, approved.Id, proposal.Id, approval).SubtaskProposals![0].ApprovedNodeId);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.DecideSubtask(owner, canvasId, approved.Id, proposal.Id,
            approval with { Title = "Replace already approved request" }));
        Assert.Equal(3, db.Queryable<AiChatSession>().Count());
        Assert.Equal(originalVersion + 1, canvas.Get(owner, canvasId)!.Version);
        await worker.PollAsync(default);
        Assert.False(chat.Pending.ContainsKey(actual.SessionId));

        collaboration.Change(owner, canvasId, approved.Id, new(Current().Version, "resume", null));
        await worker.PollAsync(default);
        Assert.False(chat.Pending.ContainsKey(actual.SessionId));
        chat.Complete("SecondInput", "Independent input");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(actual.SessionId));
        Assert.Equal("read-only", chat.Pending[actual.SessionId].Request.CodexSandboxMode);
        Assert.Contains("Check only the selected read-only scope", chat.Pending[actual.SessionId].Request.Message);
        Assert.Contains("Markdown exception table", chat.Pending[actual.SessionId].Request.Message);
        Assert.DoesNotContain("Draft record list", chat.Pending[actual.SessionId].Request.Message);
        Assert.Contains("Independent input", chat.Pending[actual.SessionId].Request.Message);
        Assert.Contains("Compared the two branches.", chat.Pending[actual.SessionId].Request.Message);
        Assert.DoesNotContain("Check recent records", chat.Pending[actual.SessionId].Request.Message);
        chat.Complete(actual.SessionId, "checked");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        var events = collaboration.ListEvents(owner, canvasId, 0, 100, approved.Id).Events;
        var decided = Assert.Single(events, item => item.Kind == "subtask_approved");
        Assert.Equal(proposal.Id, decided.SubtaskProposalId);
        Assert.True(decided.Sequence < events.Single(item => item.Kind == "task_claimed" && item.NodeId == actual.NodeId).Sequence);
    }

    [Fact]
    public async Task AgentNotesKeepTheirTaskProvenanceAndOnlyTheApprovedLeadCanAnnounceToNewlyClaimedTasks()
    {
        var lead = AddNode("Coordinator");
        var peer = AddNode("Peer");
        var sibling = AddNode("ActiveSibling");
        var review = AddNode("Summary");
        Link(lead, review);
        Link(peer, review);
        var input = ApproveRequest(lead, peer, sibling, review);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId,
            input with { AnnouncementLeadNodeId = "outside-the-approved-team" }));
        var run = collaboration.Approve(owner, canvasId, input with { AnnouncementLeadNodeId = lead.Id });
        Assert.Equal(lead.Id, run.AnnouncementLeadNodeId);
        collaboration.PublishAnnouncement(owner, canvasId, run.Id, new(Guid.NewGuid().ToString("N"), "Original scope update"));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Coordinator") && chat.Pending.ContainsKey("ActiveSibling") && chat.Pending.ContainsKey("Peer"));
        var activeSibling = chat.Pending["ActiveSibling"].Request;
        Assert.Contains("Original scope update", activeSibling.Message);
        Assert.Contains("获准代发公告", chat.Pending["Coordinator"].Request.Message);
        Assert.DoesNotContain("获准代发公告", chat.Pending["Peer"].Request.Message);

        chat.Complete("Peer", """
            Reviewed the schema.
            ```canvas-events
            {"notes":[{"kind":"progress","text":"Private progress note"}],"announcement":"Unapproved announcement"}
            ```
            """);
        await AdvanceUntil(worker, () => Current().Tasks.Single(task => task.NodeId == peer.Id).Status == "completed");
        Assert.Equal("Original scope update", Current().CurrentAnnouncement!.Text);
        var peerNote = Assert.Single(collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events, item => item.Note != null);
        Assert.Equal(peer.Id, peerNote.NodeId);
        Assert.Equal(1, peerNote.Attempt);
        Assert.True(peerNote.Note!.AuthoredByAgent);
        Assert.Equal("Peer", peerNote.Note.Author);

        chat.Complete("Coordinator", """
            Reviewed the transition rules.
            ```canvas-events
            {"notes":[{"kind":"handoff","text":"Private handoff note"},{"kind":"question","text":"Private question"}],"announcement":"Review the original rule boundary"}
            ```
            """.Replace("\n", "\r\n"));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Summary"));
        var summary = chat.Pending["Summary"].Request.Message;
        Assert.Contains("Reviewed the transition rules", summary);
        Assert.Contains("Reviewed the schema", summary);
        Assert.Contains("Review the original rule boundary", summary);
        Assert.DoesNotContain("Private", summary);
        Assert.DoesNotContain("Unapproved announcement", summary);
        Assert.DoesNotContain("Review the original rule boundary", activeSibling.Message);
        Assert.Equal(1, Current().Tasks.Single(task => task.NodeId == sibling.Id).AnnouncementVersion);
        Assert.Equal(2, Current().Tasks.Single(task => task.NodeId == review.Id).AnnouncementVersion);
        var events = collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events;
        var delegated = Assert.Single(events, item => item.Announcement?.SourceAgent != null);
        Assert.Equal(lead.Id, delegated.NodeId);
        Assert.Equal("Coordinator", delegated.Announcement!.Author);
        Assert.True(delegated.Sequence < events.Single(item => item.NodeId == review.Id && item.Kind == "task_claimed").Sequence);
        Assert.Equal(3, events.Count(item => item.Note?.AuthoredByAgent == true));
        Assert.Equal(3, collaboration.ListNotes(owner, canvasId, null).Count);

        chat.Complete("ActiveSibling", """
            Completed the independent path.
            ```canvas-events
            malformed report
            ```
            """);
        chat.Complete("Summary", "Checked the results");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        Assert.Equal(3, collaboration.ListNotes(owner, canvasId, null).Count);
    }

    [Fact]
    public async Task AgentRecordCommitsOnceWhenADurableCompletionIsReplayedAfterAWriteFailure()
    {
        var node = AddNode("ReplayAgent");
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(node));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("ReplayAgent"));
        chat.Complete("ReplayAgent", """
            Checked.
            ```canvas-events
            {"notes":[{"kind":"handoff","text":"One durable Agent record"}]}
            ```
            """);
        db.Ado.ExecuteCommand("CREATE TRIGGER reject_agent_note BEFORE INSERT ON ai_work_canvas_collaboration_event WHEN NEW.Kind = 'task_note_added' BEGIN SELECT RAISE(ABORT, 'fixture'); END;");
        var commandId = CanvasCollaborationService.ReadPlan(db.Queryable<AiWorkCanvasCollaboration>().InSingle(run.Id)).Steps[0].CommandId;
        Assert.Equal("completed", db.Queryable<AiChatCommand>().InSingle(ChatCommandStore.Key(owner.Id, commandId)).Status);
        using var restarted = Worker();
        await restarted.PollAsync(default);
        Assert.Equal("running", Current().Status);
        Assert.Empty(collaboration.ListNotes(owner, canvasId, null));
        db.Ado.ExecuteCommand("DROP TRIGGER reject_agent_note;");
        await AdvanceUntil(restarted, () => Current().Status == "completed");
        await restarted.PollAsync(default);
        Assert.Equal("One durable Agent record", Assert.Single(collaboration.ListNotes(owner, canvasId, null)).Excerpt);
        Assert.Single(collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events, item => item.Note?.AuthoredByAgent == true);
    }

    [Fact]
    public async Task TaskNotesReplayWithAuthorshipAndOnlyEnterExecutionThroughAnApprovedSnapshot()
    {
        db.CodeFirst.InitTables(typeof(AiWorkCanvasMaterialTurn));
        materialService = new(db, null!);
        var service = new CanvasCollaborationService(db, canvas, configuration, materialService);
        var source = AddNode("SourceNote");
        var downstream = AddNode("Downstream");
        Link(source, downstream);
        var project = AddTaskProject("notes-project");
        db.Updateable<AiChatSession>().SetColumns(row => row.CodeProjectId == project)
            .Where(row => row.Id == source.SessionId || row.Id == downstream.SessionId).ExecuteCommand();
        var approved = service.Approve(owner, canvasId, ApproveRequest(source, downstream));
        var noteInput = new CanvasNoteRequest(Guid.NewGuid().ToString("N"), 1, "question", "Check the handoff boundary");
        var note = service.PublishNote(owner with { Alias = "Reviewer" }, canvasId, approved.Id, source.Id, noteInput);
        Assert.Equal("Reviewer", note.Author);
        Assert.Null(note.SourceAgent);
        Assert.Equal(note.Id, service.PublishNote(owner, canvasId, approved.Id, source.Id, noteInput).Id);
        Assert.True(Assert.Throws<CanvasCollaborationException>(() => service.PublishNote(owner, canvasId, approved.Id, source.Id,
            noteInput with { Text = "Conflicting message" })).IsConflict);
        Assert.Throws<CanvasCollaborationException>(() => service.PublishNote(owner, canvasId, approved.Id, source.Id,
            noteInput with { CommandId = Guid.NewGuid().ToString("N"), Attempt = 2 }));
        var quoteInput = new CanvasNoteRequest(Guid.NewGuid().ToString("N"), 1, "handoff", null, FromReply: true);
        Assert.Throws<CanvasCollaborationException>(() => service.PublishNote(owner, canvasId, approved.Id, source.Id, quoteInput));
        var split = service.ListEvents(owner, canvasId, 0, 1, approved.Id);
        Assert.True(split.HasMore);
        var entry = Assert.Single(service.ListEvents(owner, canvasId, split.NextAfter, 20, approved.Id).Events);
        Assert.Equal(source.Id, entry.NodeId);
        Assert.Equal(note, entry.Note);

        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("SourceNote"));
        chat.Complete("SourceNote", "Verified Agent result");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Downstream"));
        var request = chat.Pending["Downstream"].Request;
        Assert.Contains("Verified Agent result", request.Message);
        Assert.DoesNotContain(note.Text, request.Message);
        Assert.Null(materialService.ResolveForExecution(owner, request));
        chat.Complete("Downstream", "checked");
        await AdvanceUntil(worker, () => service.List(owner, canvasId).Single().Status == "completed");

        chat.SaveReply(source.SessionId!, "Another session reply");
        var quote = service.PublishNote(owner, canvasId, approved.Id, source.Id, quoteInput);
        Assert.Equal("Verified Agent result", quote.Text);
        Assert.Equal("codex", quote.SourceAgent);
        Assert.Equal(new[] { quote.Id, note.Id }, service.ListNotes(owner, canvasId, project).Select(item => item.Id));
        var otherCanvas = canvas.Create(owner, new() { Name = "Unrelated canvas" });
        var reference = new CanvasMaterialReference("note", note.Id, project);
        await Assert.ThrowsAsync<CanvasCollaborationException>(() => materialService.PreviewAsync(owner, otherCanvas.Id, reference, default));
        var snapshot = await materialService.PreviewAsync(owner, canvasId, reference, default);
        Assert.Equal(note.Text, snapshot.Text);
        var next = service.Approve(owner, canvasId, ApproveRequest(downstream) with { Materials = [snapshot.Reference] });
        Assert.Equal(note.Text, materialService.ReadFrozen(owner, canvasId, next.Id, snapshot.Reference.SnapshotSha256!).Text);
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Downstream"));
        var boundRequest = chat.Pending["Downstream"].Request;
        Assert.Contains(note.Text, materialService.ResolveForExecution(owner, boundRequest)!.Context);

        db.Deleteable<AiUserCodeProject>().Where(row => row.UserId == owner.Id && row.CodeProjectId == project).ExecuteCommand();
        Assert.Empty(service.ListNotes(owner, canvasId, null));
        Assert.All(service.ListEvents(owner, canvasId, 0, 100, approved.Id).Events, item => Assert.Null(item.Note));
        Assert.Throws<CanvasCollaborationException>(() => materialService.ResolveForExecution(owner, boundRequest));
        chat.Fail("Downstream", owner.Id);
        await AdvanceUntil(worker, () => service.List(owner, canvasId).Single(item => item.Id == next.Id).Status == "failed");
    }

    [Fact]
    public async Task StopTaskWhilePausedTargetsOnlyTheApprovedAttemptAndKeepsItsDownstreamWaitingUntilRetry()
    {
        var target = AddNode("Target");
        var sibling = AddNode("Sibling");
        var join = AddNode("Dependent");
        Link(target, join);
        Link(sibling, join);
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(target, sibling, join));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Target") && chat.Pending.ContainsKey("Sibling"));
        var originalCommand = chat.Pending["Target"].Request.CommandId!;
        var queued = collaboration.SubmitFollowup(owner, canvasId, run.Id, target.Id,
            new(Guid.NewGuid().ToString("N"), 1, "queue", "Check a later revision"));
        var paused = collaboration.Change(owner, canvasId, run.Id, new(queued.Version, "pause", null));
        Assert.True(Assert.Throws<CanvasCollaborationException>(() => collaboration.Change(owner, canvasId, run.Id,
            new(paused.Version, "stop_task", target.Id, 2))).IsConflict);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.Change(new("outside", "outside"), canvasId, run.Id,
            new(paused.Version, "stop_task", target.Id, 1)));

        chat.DeferCancellation = true;
        var stop = collaboration.Change(owner, canvasId, run.Id, new(paused.Version, "stop_task", target.Id, 1));
        var recorded = stop.Tasks.Single(task => task.NodeId == target.Id);
        Assert.True(recorded.StopRequested);
        Assert.Equal("running", recorded.Status);
        await AdvanceUntil(worker, () => chat.Cancellations.Any());
        Assert.All(chat.Cancellations, value => Assert.Equal(("Target", originalCommand), value));
        Assert.True(chat.Pending.ContainsKey("Sibling"));
        Assert.Equal("running", Current().Tasks.Single(task => task.NodeId == target.Id).Status);
        Assert.Equal("stopped", Assert.Single(Current().Followups!).Status);

        // Completing between a stop request and provider cancellation must not release its dependents.
        chat.Complete("Target", "late result from stopped attempt");
        chat.Complete("Sibling", "independent result");
        await AdvanceUntil(worker, () => Current().Tasks.Single(task => task.NodeId == target.Id).Status == "stopped" &&
            Current().Tasks.Single(task => task.NodeId == sibling.Id).Status == "completed");
        Assert.False(chat.Pending.ContainsKey("Dependent"));
        var stopped = Current();
        var retried = collaboration.Change(owner, canvasId, run.Id, new(stopped.Version, "retry", target.Id, 1));
        Assert.Equal(2, retried.Tasks.Single(task => task.NodeId == target.Id).Attempt);
        Assert.False(retried.Tasks.Single(task => task.NodeId == target.Id).StopRequested);
        Assert.Equal("paused", retried.Status);
        var savedRow = db.Queryable<AiWorkCanvasCollaboration>().InSingle(run.Id);
        Assert.NotNull(Assert.Single(CanvasCollaborationService.ReadPlan(savedRow).Steps.Single(step => step.NodeId == target.Id).PreviousAttempts).MessageId);
        Assert.True(Assert.Throws<CanvasCollaborationException>(() => collaboration.Change(owner, canvasId, run.Id,
            new(retried.Version, "stop_task", target.Id, 1))).IsConflict);
        Assert.False(chat.Pending.ContainsKey("Target"));

        collaboration.Change(owner, canvasId, run.Id, new(retried.Version, "resume", null));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Target"));
        Assert.NotEqual(originalCommand, chat.Pending["Target"].Request.CommandId);
        Assert.False(chat.Pending.ContainsKey("Sibling"));
        chat.Complete("Target", "second attempt result");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Dependent"));
        var input = chat.Pending["Dependent"].Request.Message;
        Assert.Contains("second attempt result", input);
        Assert.Contains("independent result", input);
        Assert.DoesNotContain("late result from stopped attempt", input);
        chat.Complete("Dependent", "checked");
        await AdvanceUntil(worker, () => Current().Status == "completed");

        var events = collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events.Where(item => item.NodeId == target.Id).ToList();
        Assert.Equal(new[] { "task_stop_requested", "task_stopped", "task_retried" }, events.Where(item =>
            item.Kind is "task_stop_requested" or "task_stopped" or "task_retried").Select(item => item.Kind));
    }

    [Fact]
    public async Task StopTaskBeforeClaimNeverSubmitsItsChatCommand()
    {
        var skipped = AddNode("Skip");
        var independent = AddNode("Keep");
        var approved = collaboration.Approve(owner, canvasId, ApproveRequest(skipped, independent));
        var stopped = collaboration.Change(owner, canvasId, approved.Id, new(approved.Version, "stop_task", skipped.Id, 1));
        Assert.Equal("stopped", stopped.Tasks.Single(task => task.NodeId == skipped.Id).Status);
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Keep"));
        Assert.False(chat.Pending.ContainsKey("Skip"));
        Assert.Empty(chat.Cancellations);
        chat.Complete("Keep", "done");
        await AdvanceUntil(worker, () => Current().Status == "failed");
        Assert.Equal("completed", Current().Tasks.Single(task => task.NodeId == independent.Id).Status);
    }

    internal async Task VerifyEmptyCanvasAcceptanceOverHttpAsync()
    {
        var root = Directory.CreateTempSubdirectory("aiagent-canvas-acceptance-");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(90));
        try { await VerifyCanvasAcceptanceAsync(root, timeout.Token); }
        finally { DeleteRepositoryFixture(root); }
    }

    private async Task VerifyCanvasAcceptanceAsync(DirectoryInfo root, CancellationToken token)
    {
        db.CodeFirst.InitTables(typeof(AiWorkCanvasRun), typeof(AiWorkCanvasRunNode), typeof(AiProjectTask));
        var (source, upstream, head) = await InitializeRepositoryAsync(root, token);
        var project = RegisterRepositoryProject(root.FullName);
        var repository = RegisterRepository(project, source);
        var git = new GitWorkspaceService();
        var host = new FixtureHost(root.FullName);
        workspaces = new(db, git, host);
        var delivery = new CanvasCollaborationDelivery(db, git, workspaces, host, new EphemeralDataProtectionProvider());
        using var codex = UseWritableCodex(root.FullName);
        var wakeup = new CanvasCollaborationWakeup();
        var service = new CanvasCollaborationService(db, canvas, configuration, wakeup: wakeup);
        await using var app = await StartCanvasHttpFixtureAsync(host, service, delivery, workspaces, token);
        var browserToken = CreateCanvasHttpFixtureToken();
        using var client = OpenCanvasHttpClient(app, browserToken);
        const string canvases = "/api/v1/work-canvases";
        var empty = await CanvasPostAsync<WorkCanvasSnapshotDto>(client, canvases, new CreateWorkCanvasRequest { Name = "HTTP acceptance" }, token);
        Assert.Empty(empty.Nodes);
        var canvasId = empty.Id;
        var canvasRoute = $"{canvases}/{canvasId}";
        var runsRoute = $"{canvasRoute}/collaboration-runs";
        var kickoff = new CanvasCollaborationApproval(Guid.NewGuid().ToString("N"), "Inspect work order feedback", "lead",
            [new("new:lead", "Plan the inspection")], NewLeadProjectId: project);
        using (var rejected = await client.PostAsJsonAsync(runsRoute, kickoff with { NewLeadProjectId = project + 1 }, token))
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        Assert.False(db.Queryable<AiChatSession>().Any());
        var planning = await CanvasPostAsync<CanvasCollaborationRun>(client, runsRoute, kickoff, token);
        Assert.False(planning.CreatedTaskNodes);
        Assert.Equal(planning.Id, (await CanvasPostAsync<CanvasCollaborationRun>(client, runsRoute, kickoff, token)).Id);
        Assert.Empty((await client.GetFromJsonAsync<WorkCanvasSnapshotDto>(canvasRoute + "/snapshot", token))!.Nodes);
        Assert.Equal(1, db.Queryable<AiChatSession>().Count());
        var lead = Assert.Single(planning.Tasks);
        var draftRoute = $"{runsRoute}/{planning.Id}/lead-draft";
        using (var notReady = await client.GetAsync(draftRoute, token))
            Assert.Contains(notReady.StatusCode, new[] { HttpStatusCode.BadRequest, HttpStatusCode.Conflict });

        using var worker = new CanvasCollaborationWorker(db, chat, null!, NullLogger<CanvasCollaborationWorker>.Instance, configuration, workspaces, wakeup: wakeup);
        using var stopping = CancellationTokenSource.CreateLinkedTokenSource(token);
        var workerLoop = worker.RunAsync(TimeSpan.FromSeconds(1), stopping.Token);
        try
        {
            bool RunCompleted(string id) => db.Queryable<AiWorkCanvasCollaboration>().Any(row => row.Id == id && row.Status == "completed");
            await WaitForAsync(() => chat.Pending.ContainsKey(lead.SessionId), token);
            Assert.Equal("read-only", chat.Pending[lead.SessionId].Request.CodexSandboxMode);
            Assert.Contains("new:review", chat.Pending[lead.SessionId].Request.Message);
            Assert.Contains("expected_deliverable", chat.Pending[lead.SessionId].Request.Message);
            chat.Complete(lead.SessionId, """
                {"tasks":[{"node_id":"new:rules","title":"Inspect rules","instruction":"List rules and inputs","expected_deliverable":"  Draft rule list  ","area":"Rules","depends_on":[]},
                          {"node_id":"new:validation","title":"Inspect validation","instruction":"List validation points","depends_on":[]},
                          {"node_id":"new:write","title":"Apply feedback changes","instruction":"Implement the approved scope","depends_on":["new:rules","new:validation"]},
                          {"node_id":"new:review","title":"Review both paths","instruction":"Review the snapshot and findings","depends_on":["new:write","new:rules","new:validation"]}],
                 "acceptance":"List the files to verify"}
                """);
            await WaitForAsync(() => RunCompleted(planning.Id), token);
            var draft = (await client.GetFromJsonAsync<CanvasLeadDraft>(draftRoute, token))!;
            Assert.Equal(project, draft.NewTasksProjectId);
            Assert.Equal("Review both paths", draft.Tasks[3].Title);
            Assert.Equal("Draft rule list", draft.Tasks[0].ExpectedDeliverable);
            Assert.Null(draft.Tasks[1].ExpectedDeliverable);
            Assert.Empty((await client.GetFromJsonAsync<WorkCanvasSnapshotDto>(canvasRoute + "/snapshot", token))!.Nodes);
            const string approvedDeliverable = "Markdown rule report and an edge-case test record";
            var approval = new CanvasCollaborationApproval(Guid.NewGuid().ToString("N"), "Inspect revised scope", "team",
                [draft.Tasks[0] with { Instruction = "Inspect the amended rules", Agent = "codex", ExpectedDeliverable = approvedDeliverable }, draft.Tasks[1],
                    draft.Tasks[2] with { Agent = "codex", WriteRepositoryId = repository }, draft.Tasks[3]],
                draft.SourceRunId, "Check the changed endpoints");
            var oversized = approval with { Tasks = [approval.Tasks[0] with { ExpectedDeliverable = new string('x', 1001) }, .. approval.Tasks.Skip(1)] };
            using (var rejected = await client.PostAsJsonAsync(runsRoute, oversized, token))
                Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            var unapprovedTask = approval with { Tasks = [new("new:unlisted", "New task that was never proposed")] };
            using (var rejected = await client.PostAsJsonAsync(runsRoute, unapprovedTask, token))
                Assert.Contains(rejected.StatusCode, new[] { HttpStatusCode.BadRequest, HttpStatusCode.Conflict });
            var cyclic = approval with { Tasks = [approval.Tasks[0] with { DependsOn = [draft.Tasks[3].NodeId] }, .. approval.Tasks.Skip(1)] };
            using (var rejected = await client.PostAsJsonAsync(runsRoute, cyclic, token))
                Assert.Contains(rejected.StatusCode, new[] { HttpStatusCode.BadRequest, HttpStatusCode.Conflict });
            Assert.Equal(1, db.Queryable<AiChatSession>().Count());

            var approved = await CanvasPostAsync<CanvasCollaborationRun>(client, runsRoute, approval, token);
            Assert.True(approved.CreatedTaskNodes);
            Assert.Equal(planning.Id, approved.PlanningLead?.RunId);
            Assert.Equal(lead.SessionId, approved.PlanningLead?.Task.SessionId);
            Assert.Equal(approvedDeliverable, approved.Tasks[0].ExpectedDeliverable);
            var replay = await CanvasPostAsync<CanvasCollaborationRun>(client, runsRoute, approval, token);
            Assert.Equal(approved.Id, replay.Id);
            var altered = approval with { Tasks = [approval.Tasks[0] with { ExpectedDeliverable = "Different report" }, .. approval.Tasks.Skip(1)] };
            using (var rejected = await client.PostAsJsonAsync(runsRoute, altered, token))
                Assert.Equal(HttpStatusCode.Conflict, rejected.StatusCode);
            Assert.Equal(5, db.Queryable<AiChatSession>().Count());
            var actualNodes = (await client.GetFromJsonAsync<WorkCanvasSnapshotDto>(canvasRoute + "/snapshot", token))!.Nodes;
            Assert.Equal(4, actualNodes.Count);
            Assert.All(approved.Tasks, task => Assert.Contains(actualNodes, node => node.Id == task.NodeId && node.SessionId == task.SessionId));
            var (rules, validation, writer, review) = (approved.Tasks[0], approved.Tasks[1], approved.Tasks[2], approved.Tasks[3]);
            var layout = actualNodes.ToDictionary(node => node.Id);
            Assert.Equal(layout[rules.NodeId].PositionX, layout[validation.NodeId].PositionX);
            Assert.NotEqual(layout[rules.NodeId].PositionY, layout[validation.NodeId].PositionY);
            Assert.True(layout[review.NodeId].PositionX > layout[writer.NodeId].PositionX);
            await WaitForAsync(() => chat.Pending.ContainsKey(rules.SessionId) && chat.Pending.ContainsKey(validation.SessionId), token);
            Assert.False(db.Queryable<AiWorkCanvasWorkspace>().Any());
            Assert.False(chat.Pending.ContainsKey(review.SessionId));
            var active = (await client.GetFromJsonAsync<HttpCanvasRuns>(runsRoute, token))!.Runs.Single(run => run.Id == approved.Id);
            Assert.Equal("running", active.Status);
            var areaNote = new CanvasAreaNoteRequest(Guid.NewGuid().ToString("N"), "Rules", "A note added to the running area");
            var areaUpdate = await CanvasPostAsync<CanvasCollaborationRun>(client, $"{runsRoute}/{approved.Id}/area-notes", areaNote, token);
            Assert.Equal(areaNote.Text, Assert.Single(areaUpdate.AreaNotes!).Text);
            Assert.Equal("Rules", areaUpdate.Tasks.Single(task => task.NodeId == rules.NodeId).Area);
            Assert.Null(areaUpdate.Tasks.Single(task => task.NodeId == validation.NodeId).Area);
            Assert.Contains("Inspect the amended rules", chat.Pending[rules.SessionId].Request.Message);
            Assert.Contains(approvedDeliverable, chat.Pending[rules.SessionId].Request.Message);
            Assert.DoesNotContain("Draft rule list", chat.Pending[rules.SessionId].Request.Message);
            var outputRoute = $"{runsRoute}/{approved.Id}/nodes/{rules.NodeId}/attempts/1/output";
            var pendingOutput = (await client.GetFromJsonAsync<CanvasTaskObservation>(outputRoute, token))!;
            Assert.True(pendingOutput.Watching);
            Assert.Empty(pendingOutput.Events);
            var ruleJob = chat.Pending[rules.SessionId];
            using var ruleJournal = new ChatCommandStore(db).Begin(ruleJob.Request, ruleJob.User)!;
            ruleJournal.Append(new() { Type = "provider_request_started" });
            ruleJournal.Append(new() { Type = "tool_call", Content = "private fixture tool payload" });
            ruleJournal.Append(new() { Type = "tool", Content = "private fixture tool path" });
            ruleJournal.Append(new() { Type = "content", Content = "Partial report before completion" });
            var firstOutput = (await client.GetFromJsonAsync<CanvasTaskObservation>(outputRoute, token))!;
            Assert.True(firstOutput.Watching);
            Assert.Equal("running", firstOutput.Status);
            Assert.Equal(["provider_request_started", "tool", "content"], firstOutput.Events.Select(item => item.Kind));
            Assert.Null(firstOutput.Events[1].Text);
            Assert.Equal("Partial report before completion", firstOutput.Events[2].Text);
            ruleJournal.Append(new() { Type = "content", Content = "Second chunk" });
            var batchSize = 16 * 1024;
            ruleJournal.Append(new() { Type = "content", Content = new string('x', batchSize) });
            var secondOutput = (await client.GetFromJsonAsync<CanvasTaskObservation>($"{outputRoute}?after={firstOutput.NextAfter}", token))!;
            Assert.Equal(2, secondOutput.Events.Count);
            Assert.Equal("Second chunk", secondOutput.Events[0].Text);
            Assert.Equal(batchSize, secondOutput.Events[1].Text?.Length);
            Assert.False(secondOutput.Events[1].Truncated);
            using (var otherAttempt = await client.GetAsync(outputRoute.Replace("/attempts/1/", "/attempts/2/", StringComparison.Ordinal), token))
                Assert.Equal(HttpStatusCode.Conflict, otherAttempt.StatusCode);
            var eventsRoute = $"{canvasRoute}/collaboration-events?run_id={approved.Id}";
            var during = (await client.GetFromJsonAsync<CanvasCollaborationEventPage>(eventsRoute + "&limit=100", token))!;
            Assert.True(during.NextAfter > 0);

            // The worker finishes both branches and starts the reviewer with no HTTP client attached.
            client.Dispose();
            chat.Complete(rules.SessionId, """
                rules revision

                ```canvas-events
                {"deliverables":[{"title":"Rule checks","kind":"test_evidence","markdown":"## Checked scope\n- Fixture covers rejected input."}]}
                ```
                """, ruleJournal);
            await WaitForAsync(() => db.Queryable<AiWorkCanvasCollaborationEvent>().Any(entry =>
                entry.RunId == approved.Id && entry.NodeId == rules.NodeId && entry.Kind == "task_completed"), token);
            Assert.False(db.Queryable<AiWorkCanvasCollaborationEvent>().Any(entry =>
                entry.RunId == approved.Id && entry.NodeId == writer.NodeId && entry.Kind == "task_claimed"));
            chat.Complete(validation.SessionId, "validation notes");
            await WaitForAsync(() => chat.Pending.ContainsKey(review.SessionId), token);
            var reviewInput = chat.Pending[review.SessionId].Request;
            Assert.Equal("read-only", reviewInput.CodexSandboxMode);
            Assert.Contains("rules revision", reviewInput.Message);
            Assert.Contains("validation notes", reviewInput.Message);
            using var upstreamInputs = JsonDocument.Parse(reviewInput.Message.Split('\n').Single(line => line.StartsWith("[{", StringComparison.Ordinal)));
            var rulesInput = upstreamInputs.RootElement.EnumerateArray().Single(input => input.GetProperty("output").GetString() == "rules revision");
            Assert.Equal(approvedDeliverable, rulesInput.GetProperty("expectedDeliverable").GetString());
            var evidenceInput = rulesInput.GetProperty("deliverables").EnumerateArray().Single(item =>
                item.GetProperty("metadata").GetProperty("kind").GetString() == "test_evidence");
            const string checks = "## Checked scope\n- Fixture covers rejected input.";
            Assert.Equal(checks, evidenceInput.GetProperty("markdown").GetString());
            var reviewDiff = upstreamInputs.RootElement.EnumerateArray().Single(input => input.GetProperty("diff").ValueKind == JsonValueKind.Object)
                .GetProperty("diff");
            Assert.Contains("-committed source", reviewDiff.GetProperty("content").GetString());
            Assert.Contains("+isolated change", reviewDiff.GetProperty("content").GetString());
            Assert.Contains("+new isolated file", reviewDiff.GetProperty("content").GetString());
            Assert.False(reviewDiff.GetProperty("isTruncated").GetBoolean());
            chat.Complete(review.SessionId, "ready for acceptance");

            await WaitForAsync(() => RunCompleted(approved.Id), token);
            using var reopened = OpenCanvasHttpClient(app, browserToken);
            var terminalOutput = (await reopened.GetFromJsonAsync<CanvasTaskObservation>($"{outputRoute}?after={secondOutput.NextAfter}", token))!;
            Assert.False(terminalOutput.Watching);
            Assert.Equal("completed", Assert.Single(terminalOutput.Events).Kind);
            var last = (await reopened.GetFromJsonAsync<HttpCanvasRuns>(runsRoute, token))!.Runs.Single(run => run.Id == approved.Id);
            Assert.Equal("completed", last.Status);
            Assert.Equal(approvedDeliverable, last.Tasks.Single(task => task.NodeId == rules.NodeId).ExpectedDeliverable);
            var artifact = Assert.IsType<CanvasWriteArtifact>(last.Tasks.Single(task => task.NodeId == writer.NodeId).WriteArtifact);
            Assert.True(artifact.DiffValid);
            Assert.Contains(artifact.SnapshotSha256, reviewInput.Message);
            var handoff = Assert.Single(last.Tasks.Single(task => task.NodeId == review.NodeId).Handoffs!, input => input.NodeId == writer.NodeId);
            Assert.Equal(artifact.SnapshotSha256, handoff.SnapshotSha256);
            Assert.True(handoff.IncludesDiff);
            var sentWriterInput = upstreamInputs.RootElement.EnumerateArray().Single(input => input.GetProperty("diff").ValueKind == JsonValueKind.Object);
            Assert.Equal(handoff.MessageId, sentWriterInput.GetProperty("replyMessageId").GetInt64());
            var runRoute = $"{runsRoute}/{last.Id}";
            var writerRoute = $"{runRoute}/nodes/{writer.NodeId}";
            var evidence = last.Tasks.Single(task => task.NodeId == rules.NodeId).Deliverables!.Single(item => item.Kind == "test_evidence");
            var receivedRules = last.Tasks.Single(task => task.NodeId == review.NodeId).Handoffs!.Single(item => item.NodeId == rules.NodeId);
            Assert.Equal(approvedDeliverable, receivedRules.ExpectedDeliverable);
            Assert.Equal(evidence, receivedRules.Deliverables!.Single(item => item.Kind == "test_evidence"));
            Assert.Equal(evidence.ContentSha256, evidenceInput.GetProperty("metadata").GetProperty("content_sha256").GetString());
            var evidenceRoute = $"{runRoute}/nodes/{rules.NodeId}/attempts/1/deliverables/{evidence.Id}";
            Assert.Equal(checks, (await reopened.GetFromJsonAsync<CanvasTaskDeliverableContent>(evidenceRoute, token))!.Markdown);
            using (var wrongAttempt = await reopened.GetAsync(evidenceRoute.Replace("/attempts/1/", "/attempts/2/", StringComparison.Ordinal), token))
                Assert.Equal(HttpStatusCode.Conflict, wrongAttempt.StatusCode);
            var reply = (await reopened.GetFromJsonAsync<CanvasHandoffReply>(
                $"{runRoute}/nodes/{review.NodeId}/attempts/1/handoffs/{writer.NodeId}/reply", token))!;
            Assert.Equal(sentWriterInput.GetProperty("output").GetString(), reply.Output);
            var preview = (await reopened.GetFromJsonAsync<GitWorkspaceDiff>(writerRoute + "/write-diff?path=source.txt", token))!;
            Assert.Contains("+isolated change", preview.Content);
            using (var tooEarly = await reopened.PostAsJsonAsync(writerRoute + "/change-set", new { }, token))
                Assert.Contains(tooEarly.StatusCode, new[] { HttpStatusCode.BadRequest, HttpStatusCode.Conflict });
            var action = new CanvasCollaborationAction(last.Version, "accept", null, AcceptanceComment: "  Reviewed the isolated changes.  ");
            db.Deleteable<AiUserCodeProject>().Where(item => item.UserId == owner.Id && item.CodeProjectId == project).ExecuteCommand();
            var restricted = (await reopened.GetFromJsonAsync<HttpCanvasRuns>(runsRoute, token))!.Runs.Single(run => run.Id == approved.Id);
            Assert.Null(restricted.PlanningLead);
            Assert.All(restricted.Tasks, task => Assert.Null(task.Deliverables));
            Assert.All(restricted.Tasks, task => Assert.Null(task.ExpectedDeliverable));
            using (var denied = await reopened.GetAsync(outputRoute, token))
                Assert.Equal(HttpStatusCode.Conflict, denied.StatusCode);
            using (var denied = await reopened.GetAsync(evidenceRoute, token))
                Assert.Equal(HttpStatusCode.Conflict, denied.StatusCode);
            using (var denied = await reopened.PostAsJsonAsync(runRoute + "/actions", action, token))
                Assert.Equal(HttpStatusCode.BadRequest, denied.StatusCode);
            db.Insertable(new AiUserCodeProject { UserId = owner.Id, CodeProjectId = project }).ExecuteCommand();
            using (var rejected = await reopened.PostAsJsonAsync(runRoute + "/actions", action with { AcceptanceComment = new string('x', 2001) }, token))
                Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            var accepted = await CanvasPostAsync<CanvasCollaborationRun>(reopened, runRoute + "/actions", action, token);
            Assert.Equal("accepted", accepted.Status);
            Assert.Equal(owner.Username, accepted.AcceptanceReceipt?.Author);
            Assert.Equal("Reviewed the isolated changes.", accepted.AcceptanceReceipt?.Comment);
            Assert.Equal(DateTimeKind.Utc, accepted.AcceptanceReceipt!.AcceptedAt.Kind);

            var after = new List<CanvasCollaborationEvent>();
            var cursor = during.NextAfter;
            CanvasCollaborationEventPage page;
            do
            {
                page = (await reopened.GetFromJsonAsync<CanvasCollaborationEventPage>($"{eventsRoute}&after={cursor}&limit=3", token))!;
                Assert.NotEmpty(page.Events);
                Assert.All(page.Events, entry => Assert.True(entry.Sequence > cursor));
                Assert.Equal(page.Events[^1].Sequence, page.NextAfter);
                after.AddRange(page.Events);
                cursor = page.NextAfter;
            } while (page.HasMore);
            Assert.Equal(after.Select(entry => entry.Sequence).Distinct().OrderBy(sequence => sequence), after.Select(entry => entry.Sequence));
            Assert.Single(after, entry => entry.Kind == "task_artifact_captured" && entry.NodeId == writer.NodeId);
            Assert.Equal(3, Assert.Single(after, entry => entry.Kind == "task_claimed" && entry.NodeId == review.NodeId).HandoffCount);
            Assert.Equal(accepted.AcceptanceReceipt, Assert.Single(after, entry => entry.Kind == "run_accepted").AcceptanceReceipt);

            var changeSet = await CanvasPostAsync<CanvasDeliveryReceipt>(reopened, writerRoute + "/change-set", new { }, token);
            Assert.Equal("pending_approval", changeSet.Status);
            Assert.Null(changeSet.CommitSha);
            const string deliveriesRoute = "/api/v1/code-deliveries";
            var listQuery = $"?projectId={project}&changeSetId={changeSet.ChangeSetId}";
            var listed = Assert.Single((await reopened.GetFromJsonAsync<HttpCodeDeliveries>(deliveriesRoute + listQuery, token))!.ChangeSets);
            Assert.Equal(changeSet.ChangeSetId, listed.Id);
            Assert.Equal("pending_approval", listed.Status);
            var listedByAlias = Assert.Single((await reopened.GetFromJsonAsync<HttpCodeDeliveries>(deliveriesRoute + "/list" + listQuery, token))!.ChangeSets);
            Assert.Equal(listed.Id, listedByAlias.Id);
            using (var rejected = await reopened.PostAsJsonAsync(deliveriesRoute, new CreateCodeChangeSetRequest { ProjectId = project, TaskId = 999 }, token))
                Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            Assert.Equal("", await GitAsync(upstream, token, "for-each-ref", "refs/heads/canvas/"));
            db.Updateable<AiUser>().SetColumns(x => x.CanCommitCode == true).Where(x => x.Id == owner.Id).ExecuteCommand();
            var changeSetRoute = $"{deliveriesRoute}/{changeSet.ChangeSetId}";
            using (var authorized = await reopened.PostAsJsonAsync(changeSetRoute + "/approve", new CodeChangeSetApprovalRequest { Approved = true }, token))
                authorized.EnsureSuccessStatusCode();
            using (var published = await reopened.PostAsJsonAsync(changeSetRoute + "/deliver", new { }, token))
                published.EnsureSuccessStatusCode();
            var receipt = (await reopened.GetFromJsonAsync<HttpCanvasDelivery>(writerRoute + "/change-set", token))!.Delivery;
            Assert.Equal("delivered", receipt.Status);
            Assert.Equal("delivered", Assert.Single((await reopened.GetFromJsonAsync<HttpCodeDeliveries>(deliveriesRoute + listQuery, token))!.ChangeSets).Status);
            var deliveredRef = "refs/heads/" + receipt.Branch;
            Assert.Equal(receipt.CommitSha, await GitAsync(upstream, token, "rev-parse", deliveredRef));
            Assert.Equal("isolated change", await GitAsync(upstream, token, "show", deliveredRef + ":source.txt"));
            Assert.Equal(head, await GitAsync(upstream, token, "rev-parse", "refs/heads/main"));
            Assert.Equal("committed source\n", File.ReadAllText(Path.Combine(source, "source.txt")));
            await VerifyLegacyCanvasHttpAsync(reopened, token);
        }
        finally
        {
            await stopping.CancelAsync();
            await workerLoop;
        }
    }

    [Fact]
    public async Task ProjectTaskDraftCreatesNodesOnlyOnApprovalAndDispatchesTheApprovedDependencyGraph()
    {
        db.CodeFirst.InitTables(typeof(AiProjectTask));
        var project = AddTaskProject("fixture-tasks");
        var first = InsertProjectTask(project, owner.Id, "Inspect work order");
        var second = InsertProjectTask(project, owner.Id, "Review result");
        var originalVersion = canvas.Get(owner, canvasId)!.Version;
        var draft = collaboration.PreviewProjectTaskDraft(owner, canvasId, new([first, second]));
        Assert.Equal(project, draft.ProjectId);
        Assert.Contains("Inspect work order", draft.Goal);
        Assert.Contains("Source task details", draft.Tasks[0].Instruction);
        Assert.Empty(canvas.Get(owner, canvasId)!.Nodes);
        Assert.False(db.Queryable<AiChatSession>().Any());

        var request = ApproveTaskDraft(draft);
        var approved = await collaboration.ApproveAsync(owner, canvasId, request, CancellationToken.None);
        Assert.Equal(approved.Id, collaboration.Approve(owner, canvasId, request).Id);
        var snapshot = canvas.Get(owner, canvasId)!;
        Assert.Equal(originalVersion + 1, snapshot.Version);
        Assert.Null(canvas.UpdateLayout(owner, canvasId, new() { ExpectedVersion = originalVersion }));
        Assert.Equal(originalVersion + 2, canvas.UpdateLayout(owner, canvasId, new() { ExpectedVersion = snapshot.Version }));
        Assert.Equal(2, snapshot.Nodes.Count);
        Assert.All(snapshot.Nodes, node => Assert.Equal("codex", node.Session!.Agent));
        Assert.Equal(2, db.Queryable<AiChatSession>().Count());
        Assert.Empty(snapshot.Edges);
        Assert.Equal("run_approved", Assert.Single(collaboration.ListEvents(owner, canvasId, 0, 20, approved.Id).Events).Kind);
        var tasks = approved.Tasks;
        Assert.All(tasks, task => Assert.Contains(snapshot.Nodes, node => node.Id == task.NodeId && node.SessionId == task.SessionId));
        Assert.Equal(tasks[0].NodeId, Assert.Single(tasks[1].DependsOn));

        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(tasks[0].SessionId));
        Assert.False(chat.Pending.ContainsKey(tasks[1].SessionId));
        Assert.Contains("Edited assignment 1", chat.Pending[tasks[0].SessionId].Request.Message);
        chat.Complete(tasks[0].SessionId, "fixture output");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(tasks[1].SessionId));
        Assert.Contains("fixture output", chat.Pending[tasks[1].SessionId].Request.Message);
        chat.Complete(tasks[1].SessionId, "reviewed");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        Assert.Equal(approved.Id, new CanvasCollaborationService(db, canvas, configuration).List(owner, canvasId).Single().Id);
    }

    [Fact]
    public void InvalidTaskDraftOrFailedNodeInsertLeavesTheCanvasAndApprovalJournalUnchanged()
    {
        db.CodeFirst.InitTables(typeof(AiProjectTask));
        var project = AddTaskProject("fixture-tasks");
        var other = AddTaskProject("other-project");
        var first = InsertProjectTask(project, owner.Id, "First");
        var second = InsertProjectTask(project, owner.Id, "Second");
        var foreign = InsertProjectTask(project, "outside", "Other user's task");
        var outsideProject = InsertProjectTask(other, owner.Id, "Other project task");
        Assert.Throws<CanvasCollaborationException>(() => collaboration.PreviewProjectTaskDraft(owner, canvasId, new([foreign])));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.PreviewProjectTaskDraft(owner, canvasId, new([first, outsideProject])));
        var scoped = canvas.Create(owner, new() { Name = "Scoped", ScopeProjectId = other });
        Assert.Throws<CanvasCollaborationException>(() => collaboration.PreviewProjectTaskDraft(owner, scoped.Id, new([first])));

        var request = ApproveTaskDraft(collaboration.PreviewProjectTaskDraft(owner, canvasId, new([first, second])));
        var cyclic = request with { Tasks = [request.Tasks[0] with { DependsOn = [request.Tasks[1].NodeId] }, request.Tasks[1]] };
        Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId, cyclic));
        db.Updateable<AiProjectTask>().SetColumns(task => task.Description == "Updated task details").Where(task => task.Id == second).ExecuteCommand();
        Assert.True(Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId, request)).IsConflict);

        var fresh = ApproveTaskDraft(collaboration.PreviewProjectTaskDraft(owner, canvasId, new([first, second])));
        db.Ado.ExecuteCommand("CREATE TRIGGER reject_fixture_node BEFORE INSERT ON ai_work_canvas_node BEGIN SELECT RAISE(ABORT, 'fixture'); END;");
        Assert.ThrowsAny<Exception>(() => collaboration.Approve(owner, canvasId, fresh));
        Assert.False(db.Queryable<AiChatSession>().Any());
        Assert.False(db.Queryable<AiWorkCanvasCollaborationEvent>().Any());
        Assert.Empty(collaboration.List(owner, canvasId));
        Assert.Empty(canvas.Get(owner, canvasId)!.Nodes);
        db.Ado.ExecuteCommand("DROP TRIGGER reject_fixture_node;");
        Assert.Equal(2, collaboration.Approve(owner, canvasId, fresh).Tasks.Count);
    }

    [Fact]
    public async Task ApprovedMaterialsFreezeFourSourceTypesAndRecheckCrossProjectAccessBeforeExecution()
    {
        var root = Directory.CreateTempSubdirectory("aiagent-canvas-materials-");
        try
        {
            db.CodeFirst.InitTables(typeof(AiProjectTask), typeof(AiProjectMarkdownDocument), typeof(AiWorkCanvasMaterialTurn));
            var destination = new AiCodeProject { Name = "destination-fixture", DisplayName = "Destination", RootPath = Directory.CreateDirectory(Path.Combine(root.FullName, "destination")).FullName };
            var source = new AiCodeProject { Name = "source-fixture", DisplayName = "Source", RootPath = Directory.CreateDirectory(Path.Combine(root.FullName, "source")).FullName };
            destination.Id = db.Insertable(destination).ExecuteReturnBigIdentity();
            source.Id = db.Insertable(source).ExecuteReturnBigIdentity();
            db.Insertable(new[]
            {
                new AiUserCodeProject { UserId = owner.Id, CodeProjectId = destination.Id },
                new AiUserCodeProject { UserId = owner.Id, CodeProjectId = source.Id }
            }).ExecuteCommand();
            materialService = new(db, new CodeRepositoryManager(db, configuration, NullLogger<CodeRepositoryManager>.Instance, null!));
            var service = new CanvasCollaborationService(db, canvas, configuration, materialService);
            var first = AddNode("MaterialLead");
            var second = AddNode("MaterialReview");
            Link(first, second);
            var sessions = new[] { first.SessionId, second.SessionId };
            db.Updateable<AiChatSession>().SetColumns(row => row.CodeProjectId == destination.Id).Where(row => sessions.Contains(row.Id)).ExecuteCommand();
            db.Insertable(new AiChatSession { Id = "source-session", UserId = owner.Id, Title = "Prior review", CodeProjectId = source.Id }).ExecuteCommand();
            db.Insertable(new AiChatSession { Id = "private-session", UserId = "someone", Title = "Private review", CodeProjectId = source.Id }).ExecuteCommand();
            var messageId = chat.SaveReply("source-session", "selected conversation fragment");
            var privateMessageId = chat.SaveReply("private-session", "private content");
            var task = new AiProjectTask { UserId = owner.Id, CodeProjectId = source.Id, Title = "Original task", Description = "selected task details" };
            task.Id = db.Insertable(task).ExecuteReturnBigIdentity();
            var path = Path.Combine(source.RootPath, "fixture.md");
            File.WriteAllText(path, "version one of document");
            var set = new AiCodeChangeSet { ProjectId = source.Id, Title = "Original changes", Summary = "selected change summary", Status = "pending_approval" };
            set.Id = db.Insertable(set).ExecuteReturnBigIdentity();
            db.Insertable(new AiCodeChangeSetRepository
            {
                ChangeSetId = set.Id, RepositoryName = "fixture", Branch = "review", SnapshotSha256 = new string('a', 64), FilesJson = """["source.txt"]"""
            }).ExecuteCommand();

            CanvasMaterialReference[] sources =
            [
                new("task", task.Id.ToString(), source.Id), new("message", messageId.ToString(), source.Id),
                new("document", ProjectId: source.Id, RepositoryName: "__project_root__", Path: "fixture.md"),
                new("change_set", set.Id.ToString(), source.Id),
            ];
            await Assert.ThrowsAsync<CanvasCollaborationException>(() =>
                materialService.PreviewAsync(owner, canvasId, new("message", privateMessageId.ToString(), source.Id), default));
            await Assert.ThrowsAsync<CanvasCollaborationException>(() =>
                materialService.PreviewAsync(owner, canvasId, sources[2] with { Path = "../destination/fixture.md" }, default));
            var preview = new List<CanvasMaterialSnapshot>();
            foreach (var reference in sources) preview.Add(await materialService.PreviewAsync(owner, canvasId, reference, default));
            Assert.Contains("selected task details", preview[0].Text);
            Assert.Equal("selected conversation fragment", preview[1].Text);
            Assert.Equal("version one of document", preview[2].Text);
            Assert.Contains("source.txt", preview[3].Text);
            var leadInput = ApproveRequest(first) with { Scope = "lead", Materials = preview.Select(item => item.Reference).ToArray() };

            File.WriteAllText(path, "edited before approval");
            var stale = await Assert.ThrowsAsync<CanvasCollaborationException>(() => service.ApproveAsync(owner, canvasId, leadInput, default));
            Assert.True(stale.IsConflict);
            Assert.Empty(service.List(owner, canvasId));
            File.WriteAllText(path, "version one of document");
            var lead = await service.ApproveAsync(owner, canvasId, leadInput, default);
            Assert.Equal(4, lead.Materials!.Count);
            var leadSession = Assert.Single(lead.Tasks).SessionId;
            using var worker = Worker();
            await AdvanceUntil(worker, () => chat.Pending.ContainsKey(leadSession));
            var leadRequest = chat.Pending[leadSession].Request;
            Assert.DoesNotContain("version one of document", leadRequest.Message);
            var replayed = JsonSerializer.Deserialize<ChatCompleteRequest>(JsonSerializer.Serialize(leadRequest))!;
            var bound = materialService.ResolveForExecution(owner, replayed)!;
            Assert.Equal([source.Id], bound.ProjectIds);
            Assert.Contains("version one of document", bound.Context);
            Assert.Contains("selected conversation fragment", bound.Context);
            replayed.Message += "modified";
            Assert.Throws<UnauthorizedAccessException>(() => materialService.ResolveForExecution(owner, replayed));

            File.WriteAllText(path, "edited after approval");
            chat.Complete(leadSession, JsonSerializer.Serialize(new
            {
                tasks = new[] { new { node_id = first.Id, instruction = "Inspect", depends_on = Array.Empty<string>() },
                    new { node_id = second.Id, instruction = "Review", depends_on = new[] { first.Id } } },
                acceptance = "Check the frozen sources"
            }));
            await AdvanceUntil(worker, () => service.List(owner, canvasId).Single(item => item.Id == lead.Id).Status == "completed");
            var draft = service.GetLeadDraft(owner, canvasId, lead.Id);
            var teamInput = ApproveRequest(first, second) with
            {
                SourceRunId = lead.Id, Tasks = draft.Tasks, Materials = draft.Materials!.Select(item => item.Reference).ToArray()
            };
            var team = await service.ApproveAsync(owner, canvasId, teamInput, default);
            Assert.Empty(team.Materials![2].Text);
            Assert.Equal("version one of document", materialService.ReadFrozen(owner, canvasId, team.Id, team.Materials[2].Reference.SnapshotSha256!).Text);
            Assert.Equal(team.Id, (await service.ApproveAsync(owner, canvasId, teamInput, default)).Id);
            await AdvanceUntil(worker, () => chat.Pending.ContainsKey("MaterialLead"));
            var queuedRequest = chat.Pending["MaterialLead"].Request;
            var queuedMaterials = materialService.ResolveForExecution(owner, queuedRequest)!;
            Assert.Contains("version one of document", queuedMaterials.Context);
            var commandStore = new ChatCommandStore(db);
            var recorded = new ChatCompleteRequest { CommandId = "recorded-material-turn", SessionId = first.SessionId, RuntimeUserId = owner.Id };
            using (var lease = commandStore.Begin(recorded, owner, queuedMaterials.ProjectIds)!)
                lease.Append(new() { Type = "completed" });
            db.Deleteable<AiUserCodeProject>().Where(item => item.UserId == owner.Id && item.CodeProjectId == source.Id).ExecuteCommand();
            recorded.RecoverOnly = true;
            Assert.Throws<UnauthorizedAccessException>(() => commandStore.Begin(recorded, owner));
            Assert.Throws<CanvasCollaborationException>(() => materialService.ResolveForExecution(owner, queuedRequest));
            Assert.Throws<CanvasCollaborationException>(() => materialService.ReadFrozen(owner, canvasId, team.Id, team.Materials[2].Reference.SnapshotSha256!));
            Assert.Empty(service.List(owner, canvasId).Single(item => item.Id == team.Id).Materials!);
            chat.Complete("MaterialLead", "checked");
            await AdvanceUntil(worker, () => service.List(owner, canvasId).Single(item => item.Id == team.Id).Status == "failed");
            Assert.DoesNotContain("MaterialReview", chat.Pending.Keys);
        }
        finally { root.Delete(recursive: true); }
    }

    [Fact]
    public async Task AreasPinTheirOwnNotesAndShareReportsOnlyWithinTheirApprovedBoundary()
    {
        var writer = AddNode("AreaWriter");
        var peer = AddNode("AreaPeer");
        var stranger = AddNode("OtherArea");
        var reviewer = AddNode("CrossAreaReviewer");
        var draft = ApproveRequest(writer, peer, stranger, reviewer);
        var run = collaboration.Approve(owner, canvasId, draft with
        {
            MaxParallelTasks = 1,
            Tasks = [draft.Tasks[0] with { Area = "Rules" }, draft.Tasks[1] with { Area = "Rules" },
                draft.Tasks[2] with { Area = "Review" }, draft.Tasks[3] with { Area = "Review", DependsOn = [writer.Id] }],
        });
        var first = new CanvasAreaNoteRequest(Guid.NewGuid().ToString("N"), "Rules", "rules-only-marker-v1");
        var appended = collaboration.AppendAreaNote(owner, canvasId, run.Id, first);
        Assert.Equal(appended.Version, collaboration.AppendAreaNote(owner, canvasId, run.Id, first).Version);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.AppendAreaNote(owner, canvasId, run.Id, first with { Area = "Unknown" }));
        collaboration.AppendAreaNote(owner, canvasId, run.Id, new(Guid.NewGuid().ToString("N"), "Review", "review-only-marker"));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("AreaWriter"));
        var firstRequest = chat.Pending["AreaWriter"].Request.Message;
        Assert.Contains("rules-only-marker-v1", firstRequest);
        Assert.DoesNotContain("review-only-marker", firstRequest);
        collaboration.AppendAreaNote(owner, canvasId, run.Id, new(Guid.NewGuid().ToString("N"), "Rules", "rules-only-marker-v2"));
        Assert.DoesNotContain("rules-only-marker-v2", firstRequest);
        Assert.Equal(1, Current().Tasks[0].AreaVersion);
        chat.Complete("AreaWriter", WithAgentReport("rules-area-artifact", new { area = "Review", area_notes = new[] { "rules-agent-note" } }));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("AreaPeer"));
        var peerRequest = chat.Pending["AreaPeer"].Request.Message;
        Assert.Contains("rules-only-marker-v2", peerRequest);
        Assert.Contains("rules-area-artifact", peerRequest);
        Assert.Contains("rules-agent-note", peerRequest);
        var agentNote = Assert.Single(Current().AreaNotes!, note => note.SourceNodeId == writer.Id);
        Assert.Equal("Rules", agentNote.Area);
        Assert.Equal(3, agentNote.Version);
        Assert.DoesNotContain("review-only-marker", peerRequest);
        Assert.Equal("Rules", Assert.Single(Current().Tasks[1].Handoffs!).SharedArea);
        chat.Complete("AreaPeer", "peer-public-report");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("OtherArea"));
        var other = chat.Pending["OtherArea"].Request.Message;
        Assert.Contains("review-only-marker", other);
        Assert.DoesNotContain("rules-area-artifact", other);
        Assert.DoesNotContain("rules-only-marker", other);
        Assert.DoesNotContain("rules-agent-note", other);
        chat.Complete("OtherArea", "review-area-report");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("CrossAreaReviewer"));
        var review = chat.Pending["CrossAreaReviewer"].Request.Message;
        Assert.Contains("rules-area-artifact", review);
        Assert.Contains("review-area-report", review);
        Assert.DoesNotContain("peer-public-report", review);
        Assert.DoesNotContain("rules-only-marker", review);
        chat.Complete("CrossAreaReviewer", "reviewed both scopes");
        await AdvanceUntil(worker, () => Current().Status == "completed");
    }

    [Fact]
    public async Task NamedCanvasFilesAreLiveWithinApprovedAreasAndCodexCanAppend()
    {
        using var root = new CanvasTestDirectory("canvas-codex-area-files-");
        var project = RegisterRepositoryProject(root.Path);
        var writer = AddNode("FileWriter");
        var reviewer = AddNode("FileReviewer");
        var unrelated = AddNode("OtherAreaFileWriter");
        Link(writer, reviewer);
        var sessions = new[] { writer.SessionId, reviewer.SessionId, unrelated.SessionId };
        db.Updateable<AiChatSession>().SetColumns(item => item.CodeProjectId == project).Where(item => sessions.Contains(item.Id)).ExecuteCommand();
        var draft = ApproveRequest(writer, reviewer, unrelated);
        var run = collaboration.Approve(owner, canvasId, draft with
        {
            AreaFiles = true,
            Tasks = [draft.Tasks[0] with { Area = "Rules" },
                draft.Tasks[1] with { Area = "Review", ReadAreas = ["Rules"] },
                draft.Tasks[2] with { Area = "Private" }],
        });
        collaboration.AppendAreaNote(owner, canvasId, run.Id, new(Guid.NewGuid().ToString("N"), "Private", "private-only-fixture", "private.md"));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("FileWriter") && chat.Pending.ContainsKey("FileReviewer"));
        Assert.Empty(Current().Tasks[1].DependsOn);
        Assert.Empty(Current().Tasks[1].Handoffs ?? []);
        var writerRequest = chat.Pending["FileWriter"].Request;
        writerRequest.RuntimeUserId = owner.Id;
        writerRequest.TurnControl = new CodexTurnControl();
        var reviewRequest = chat.Pending["FileReviewer"].Request;
        reviewRequest.RuntimeUserId = owner.Id;
        Assert.Null(Current().Tasks[0].LiveCommandId);
        await chat.NotifyAsync(writer.SessionId!, "delivery_started");
        await AdvanceUntil(worker, () => Current().Tasks[0].LiveCommandId == writerRequest.CommandId);

        configuration["Codex:Command"] = WriteCodexAppServerFixture(root.Path);
        File.WriteAllText(Path.Combine(root.Path, "release.mark"), "");
        File.WriteAllText(Path.Combine(root.Path, "canvas-tool.mark"), "");
        using var codex = new CodexChatService(db, configuration, new FixtureCodexPolicy(native: true), null!);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        Assert.Equal("fixture response", (await codex.CompleteAsync(writerRequest, null, timeout.Token)).Content);

        CanvasCollaborationService.AreaFileResult Tool(ChatCompleteRequest request, object input, string callId = "read") =>
            CanvasCollaborationService.UseAreaFiles(db, request, callId, JsonSerializer.SerializeToElement(input));

        var taskList = Tool(reviewRequest, new { action = "tasks" });
        Assert.True(taskList.Success);
        Assert.Contains(writer.Id, taskList.Text);
        Assert.DoesNotContain(unrelated.Id, taskList.Text);
        Assert.False(Tool(reviewRequest, new { action = "search", task = unrelated.Id }).Success);
        var corpus = Tool(reviewRequest, new { action = "search", query = "fixture" });
        Assert.True(corpus.Success);
        Assert.Contains("findings.md", corpus.Text);
        Assert.DoesNotContain("private.md", corpus.Text);
        var visible = Tool(reviewRequest, new { action = "read", task = writer.Id, file = "findings.md" });
        Assert.True(visible.Success);
        Assert.Contains("fixture from active Codex", visible.Text);
        Assert.DoesNotContain("outside thread", visible.Text);
        Assert.False(Tool(reviewRequest, new { action = "read", area = "Private", file = "private.md" }).Success);
        Assert.False(Tool(reviewRequest, new { action = "append", area = "Rules", file = "findings.md", markdown = "blocked" }).Success);
        Assert.False(Tool(reviewRequest, new { action = "append", task = writer.Id, file = "findings.md", markdown = "blocked" }).Success);
        Assert.False(Tool(reviewRequest, new { action = "append", file = "../findings.md", markdown = "blocked" }).Success);
        var newEntry = new { action = "append", file = "review.md", markdown = "Reviewed" };
        var first = Tool(reviewRequest, newEntry, "same-call");
        Assert.True(first.Success);
        Assert.Equal(first, Tool(reviewRequest, newEntry, "same-call"));
        Assert.False(Tool(reviewRequest, new { action = "append", file = "review.md", markdown = "Different" }, "same-call").Success);
        Assert.Single(Current().AreaNotes!, note => note.File == "findings.md");
        Assert.Single(Current().AreaNotes!, note => note.File == "review.md");
        Assert.Contains(collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events, item => item.Kind == "area_note_added");
        chat.Complete("FileWriter", "Published only to the Rules area file.");
        await AdvanceUntil(worker, () => Current().Tasks[0].Status == "completed");
        var reportFile = Assert.Single(Current().AreaNotes!, note => note.IsDeliverable);
        Assert.Equal("Rules", reportFile.Area);
        Assert.Contains("Published only to the Rules area file.", Tool(reviewRequest, new { action = "read", task = writer.Id, file = reportFile.File }).Text);
        Assert.DoesNotContain("Published only to the Rules area file.", reviewRequest.Message);
        chat.Complete("FileReviewer", "finished");
        await AdvanceUntil(worker, () => Current().Tasks[1].Status == "completed");
        Assert.False(Tool(reviewRequest, new { action = "search" }).Success);
    }

    private sealed class CanvasTestDirectory(string prefix) : IDisposable
    {
        private readonly DirectoryInfo root = Directory.CreateTempSubdirectory(prefix);
        public string Path => root.FullName;
        public void Dispose() => root.Delete(recursive: true);
    }

    [Fact]
    public async Task MissingExpectedOutputBlocksDownstreamUntilTheSameApprovedTaskProducesAnArtifact()
    {
        var source = AddNode("Source", agent: "default");
        var review = AddNode("Review");
        Link(source, review);
        var draft = ApproveRequest(source, review);
        var approved = collaboration.Approve(owner, canvasId, draft with
        {
            Tasks = [draft.Tasks[0] with { ExpectedDeliverable = "Markdown boundary report" }, draft.Tasks[1]],
        });
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Source"));
        var execution = chat.Pending["Source"].Request;
        Assert.Null(execution.Agent);
        Assert.Equal("read_only", execution.Mode);
        Assert.Contains("Markdown boundary report", execution.Message);
        var recoveredInput = AgentContext.FromRequest(new() { CommandId = execution.CommandId, Mode = "chat", Message = execution.Message });
        var tools = new ToolDispatcher(null!, null!, null!, db);
        Assert.Equal("read_only", recoveredInput.Mode);
        Assert.DoesNotContain(tools.GetDefinitions(recoveredInput), tool => tool.Name == AgentToolNames.WriteDashboardFile);
        var denied = await tools.DispatchAsync(recoveredInput, [new() { Name = AgentToolNames.WriteDashboardFile }], default);
        Assert.False(Assert.Single(denied.Results).Success);
        chat.Complete("Source", """
            ```canvas-events
            {"notes":[{"kind":"progress","text":"Nothing was submitted"}]}
            ```
            """);
        await AdvanceUntil(worker, () => Current().Status == "failed");
        Assert.Null(Current().Tasks[0].Deliverables?.FirstOrDefault());
        Assert.Contains("未提交报告", Current().Tasks[0].Error);
        Assert.Equal("pending", Current().Tasks[1].Status);
        Assert.False(chat.Pending.ContainsKey("Review"));
        Assert.DoesNotContain(collaboration.ListEvents(owner, canvasId, 0, 100, approved.Id).Events, entry => entry.Kind == "task_note_added");

        collaboration.Change(owner, canvasId, approved.Id, new(Current().Version, "retry", source.Id, 1));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Source"));
        Assert.Contains("Markdown boundary report", chat.Pending["Source"].Request.Message);
        chat.Complete("Source", "## Boundary report\n- Scope checked");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Review"));
        Assert.Contains("Boundary report", chat.Pending["Review"].Request.Message);
        var received = Assert.Single(Current().Tasks[1].Handoffs!);
        Assert.Equal(2, received.Attempt);
        Assert.Equal("Markdown boundary report", received.ExpectedDeliverable);
        chat.Complete("Review", "Reviewed second attempt");
        await AdvanceUntil(worker, () => Current().Status == "completed");
    }

    [Fact]
    public async Task ApprovesOncePausesAndJoinsOnlyRepliesFromThisRun()
    {
        var a = AddNode("A");
        var b = AddNode("B");
        var join = AddNode("Join");
        Link(a, join);
        Link(b, join);
        var request = ApproveRequest(a, b, join);
        var approved = collaboration.Approve(owner, canvasId, request);
        Assert.Equal(approved.Id, collaboration.Approve(owner, canvasId, request).Id);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId, request with { Goal = "Changed goal" }));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.List(new("someone", "someone"), canvasId));

        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.Count == 2);
        var firstCommand = chat.Pending["A"].Request.CommandId;
        var running = Current();
        Assert.Equal("pending", running.Tasks.Single(x => x.NodeId == join.Id).Status);
        var paused = collaboration.Change(owner, canvasId, running.Id, new(running.Version, "pause", null));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.Change(owner, canvasId, running.Id, new(running.Version, "stop", null)));
        Assert.Equal("paused", paused.Status);

        chat.Complete("A", "answer-a");
        var boundedReply = "answer-b" + new string('x', 4991);
        chat.Complete("B", boundedReply + "😀 remaining");
        chat.SaveReply("A", "unrelated newer reply");
        await AdvanceUntil(worker, () => Current().Tasks.Count(x => x.Status == "completed") == 2);
        Assert.Equal("paused", Current().Status);
        Assert.Empty(chat.Pending);

        var latest = Current();
        collaboration.Change(owner, canvasId, latest.Id, new(latest.Version, "resume", null));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Join"));
        var input = chat.Pending["Join"].Request;
        Assert.Contains("answer-a", input.Message);
        Assert.Contains("answer-b", input.Message);
        Assert.DoesNotContain("unrelated newer reply", input.Message);
        Assert.Equal("queue", input.DeliveryIntent);
        var handoffs = Current().Tasks.Single(task => task.NodeId == join.Id).Handoffs!;
        Assert.Equal(firstCommand, handoffs.Single(source => source.NodeId == a.Id).CommandId);
        Assert.Equal("answer-a", collaboration.ReadHandoffReply(owner, canvasId, approved.Id, join.Id, 1, a.Id).Output);
        var truncated = collaboration.ReadHandoffReply(owner, canvasId, approved.Id, join.Id, 1, b.Id);
        Assert.Equal(boundedReply, truncated.Output);
        Assert.True(truncated.Truncated);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.ReadHandoffReply(owner, canvasId, approved.Id, join.Id, 1, join.Id));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.ReadHandoffReply(new("someone", "someone"), canvasId, approved.Id, join.Id, 1, a.Id));

        chat.Fail("Join", owner.Id);
        await AdvanceUntil(worker, () => Current().Status == "failed");
        collaboration.Change(owner, canvasId, approved.Id, new(Current().Version, "retry", join.Id, 1));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Join"));
        var reopened = new CanvasCollaborationService(db, new WorkCanvasService(db), configuration);
        var retriedTask = Assert.Single(Assert.Single(reopened.List(owner, canvasId)).Tasks, task => task.NodeId == join.Id);
        Assert.Equal(2, retriedTask.Attempt);
        var previous = Assert.Single(retriedTask.PreviousAttempts!).Handoffs!;
        Assert.Equal(handoffs.Select(source => source with { Deliverables = null }), previous.Select(source => source with { Deliverables = null }));
        Assert.Equal(handoffs.SelectMany(source => source.Deliverables!), previous.SelectMany(source => source.Deliverables!));
        Assert.Equal("answer-a", reopened.ReadHandoffReply(owner, canvasId, approved.Id, join.Id, 1, a.Id).Output);
        chat.Complete("Join", "joined");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        var completed = Current();
        Assert.Equal("accepted", collaboration.Change(owner, canvasId, completed.Id, new(completed.Version, "accept", null)).Status);
        var report = Assert.Single(handoffs.Single(source => source.NodeId == a.Id).Deliverables!);
        Assert.Equal("answer-a", reopened.ReadDeliverable(owner, canvasId, approved.Id, a.Id, 1, report.Id).Markdown);
        var sourceMessageId = handoffs.Single(source => source.NodeId == a.Id).MessageId;
        db.Updateable<AiChatMessage>().SetColumns(message => message.Content == "changed text").Where(message => message.Id == sourceMessageId).ExecuteCommand();
        Assert.Throws<CanvasCollaborationException>(() => reopened.ReadDeliverable(owner, canvasId, approved.Id, a.Id, 1, report.Id));
        db.Updateable<AiChatSession>().SetColumns(session => session.IsArchived == true).Where(session => session.Id == a.SessionId).ExecuteCommand();
        Assert.Throws<CanvasCollaborationException>(() => reopened.ReadHandoffReply(owner, canvasId, approved.Id, join.Id, 1, a.Id));
    }

    [Fact]
    public async Task AnnouncementsAreIdempotentAndSnapshotOnlyWhenTheTaskIsClaimed()
    {
        var first = AddNode("First");
        var dependent = AddNode("Dependent");
        Link(first, dependent);
        var project = new AiCodeProject { Name = "announcements-fixture", DisplayName = "Fixture" };
        project.Id = db.Insertable(project).ExecuteReturnBigIdentity();
        db.Insertable(new AiUserCodeProject { UserId = owner.Id, CodeProjectId = project.Id }).ExecuteCommand();
        var sessionIds = new[] { first.SessionId, dependent.SessionId };
        db.Updateable<AiChatSession>().SetColumns(row => row.CodeProjectId == project.Id).Where(row => sessionIds.Contains(row.Id)).ExecuteCommand();
        var approved = collaboration.Approve(owner, canvasId, ApproveRequest(first, dependent));
        var opening = new CanvasAnnouncementRequest(Guid.NewGuid().ToString("N"), "opening material");
        var published = collaboration.PublishAnnouncement(owner, canvasId, approved.Id, opening);
        Assert.Equal(1, published.CurrentAnnouncement?.Version);
        Assert.Equal(published.Version, collaboration.PublishAnnouncement(owner, canvasId, approved.Id, opening).Version);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.PublishAnnouncement(owner, canvasId, approved.Id, opening with { Text = "different" }));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.PublishAnnouncement(new("outside", "outside"), canvasId, approved.Id, opening));

        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("First"));
        var active = chat.Pending["First"].Request;
        Assert.Contains("opening material", active.Message);
        var running = Current();
        collaboration.Change(owner, canvasId, running.Id, new(running.Version, "pause", null));
        var middle = new CanvasAnnouncementRequest(Guid.NewGuid().ToString("N"), "superseded material");
        var latest = new CanvasAnnouncementRequest(Guid.NewGuid().ToString("N"), "current material");
        Assert.Equal(2, collaboration.PublishAnnouncement(owner, canvasId, approved.Id, middle).CurrentAnnouncement?.Version);
        Assert.Equal(3, collaboration.PublishAnnouncement(owner, canvasId, approved.Id, latest).CurrentAnnouncement?.Version);
        Assert.Equal(1, Current().Tasks.Single(task => task.NodeId == first.Id).AnnouncementVersion);
        Assert.Null(Current().Tasks.Single(task => task.NodeId == dependent.Id).AnnouncementVersion);
        Assert.DoesNotContain("current material", active.Message);
        Assert.Single(chat.Pending);

        chat.Complete("First", "source output");
        await AdvanceUntil(worker, () => Current().Tasks.Single(task => task.NodeId == first.Id).Status == "completed");
        var paused = Current();
        Assert.Empty(chat.Pending);
        var reloaded = new CanvasCollaborationService(db, canvas, configuration);
        Assert.Equal("current material", Assert.Single(reloaded.List(owner, canvasId)).CurrentAnnouncement?.Text);
        reloaded.Change(owner, canvasId, paused.Id, new(paused.Version, "resume", null));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Dependent"));
        var downstream = chat.Pending["Dependent"].Request;
        Assert.Contains("current material", downstream.Message);
        Assert.Contains("source output", downstream.Message);
        Assert.DoesNotContain("opening material", downstream.Message);
        Assert.DoesNotContain("superseded material", downstream.Message);
        Assert.Equal(3, Current().Tasks.Single(task => task.NodeId == dependent.Id).AnnouncementVersion);

        var events = collaboration.ListEvents(owner, canvasId, 0, 100, approved.Id).Events;
        Assert.Equal([1, 2, 3], events.Where(row => row.Kind == "run_announcement_published").Select(row => row.Announcement!.Version));
        Assert.Equal([1, 3], events.Where(row => row.Kind == "task_claimed").Select(row => row.AnnouncementVersion!.Value));
        chat.Complete("Dependent", "done");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        Assert.Equal(Current().Version, reloaded.PublishAnnouncement(owner, canvasId, approved.Id, latest).Version);
        Assert.True(Assert.Throws<CanvasCollaborationException>(() =>
            reloaded.PublishAnnouncement(owner, canvasId, approved.Id, latest with { CommandId = Guid.NewGuid().ToString("N") })).IsConflict);

        db.Deleteable<AiUserCodeProject>().Where(row => row.UserId == owner.Id && row.CodeProjectId == project.Id).ExecuteCommand();
        Assert.Null(Current().CurrentAnnouncement);
        Assert.All(collaboration.ListEvents(owner, canvasId, 0, 100, approved.Id).Events, row => Assert.Null(row.Announcement));
    }

    [Fact]
    public async Task FollowupsBindToTheAttemptAndNextRoundWaitsForParentAndResume()
    {
        var source = AddNode("Source");
        var review = AddNode("Review");
        Link(source, review);
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(source, review));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Source"));
        var original = chat.Pending["Source"].Request;
        var queued = new CanvasFollowupRequest(Guid.NewGuid().ToString("N"), 1, "queue", "check next round");
        var steered = new CanvasFollowupRequest(Guid.NewGuid().ToString("N"), 1, "steer", "add to current work");
        Assert.Throws<CanvasCollaborationException>(() => collaboration.SubmitFollowup(owner, canvasId, run.Id, source.Id, queued with { Attempt = 2 }));
        Assert.Throws<CanvasCollaborationException>(() => collaboration.SubmitFollowup(new("outside", "outside"), canvasId, run.Id, source.Id, queued));
        var accepted = collaboration.SubmitFollowup(owner, canvasId, run.Id, source.Id, queued);
        Assert.Equal("pending", Assert.Single(accepted.Followups!).Status);
        Assert.Equal(accepted.Version, collaboration.SubmitFollowup(owner, canvasId, run.Id, source.Id, queued).Version);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.SubmitFollowup(owner, canvasId, run.Id, review.Id, queued));
        collaboration.SubmitFollowup(owner, canvasId, run.Id, source.Id, steered);
        await AdvanceUntil(worker, () => Current().Followups!.Any(item => item.Status == "steered"));
        var added = Assert.Single(chat.NativeFollowups);
        Assert.Equal(original.CommandId, added.CanvasSteerTargetCommandId);
        Assert.Contains("add to current work", added.Message);
        Assert.Same(original, chat.Pending["Source"].Request);
        var running = Current();
        collaboration.Change(owner, canvasId, run.Id, new(running.Version, "pause", null));
        chat.Complete("Source", "parent-only result");
        chat.SaveReply("Source", "unrelated conversation");
        await AdvanceUntil(worker, () => Current().Tasks[0].Status == "completed");
        Assert.Empty(chat.Pending);
        var restored = new CanvasCollaborationService(db, canvas, configuration);
        var paused = Assert.Single(restored.List(owner, canvasId));
        Assert.Equal("pending", paused.Followups!.Single(item => item.Id == queued.CommandId).Status);
        restored.Change(owner, canvasId, run.Id, new(paused.Version, "resume", null));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Source") && chat.Pending.ContainsKey("Review"));
        var next = chat.Pending["Source"].Request;
        Assert.Equal("queue", next.DeliveryIntent);
        Assert.Equal("read-only", next.CodexSandboxMode);
        Assert.Equal("read_only", next.Mode);
        Assert.Null(next.CanvasSteerTargetCommandId);
        Assert.Contains("parent-only result", next.Message);
        Assert.Contains("check next round", next.Message);
        Assert.DoesNotContain("unrelated conversation", next.Message);
        Assert.Contains("parent-only result", chat.Pending["Review"].Request.Message);
        Assert.DoesNotContain("check next round", chat.Pending["Review"].Request.Message);
        await chat.Pending["Source"].Send(new() { Type = "delivery_accepted", Metadata = { ["position"] = 7L } }, default);
        await AdvanceUntil(worker, () => Current().Followups!.Single(item => item.Mode == "queue").QueuePosition == 7);
        Assert.Equal("accepted", Current().Followups!.Single(item => item.Mode == "queue").DeliveryStage);
        await chat.NotifyAsync("Source", "provider_request_started");
        await AdvanceUntil(worker, () => Current().Followups!.Single(item => item.Mode == "queue").DeliveryStage == "started");
        chat.Complete("Review", "reviewed original work");
        await AdvanceUntil(worker, () => Current().Tasks[1].Status == "completed");
        Assert.Equal("running", Current().Status);
        chat.Complete("Source", "separate next round result");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        var events = collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events;
        Assert.Equal(["followup_received", "followup_chat_accepted", "followup_agent_started", "followup_completed"],
            events.Where(item => item.FollowupId == queued.CommandId).Select(item => item.Kind));
    }

    [Fact]
    public async Task StoppingTheRunWithdrawsAnUnsubmittedNextRound()
    {
        var node = AddNode("Active");
        var approved = collaboration.Approve(owner, canvasId, ApproveRequest(node));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Active"));
        var input = new CanvasFollowupRequest(Guid.NewGuid().ToString("N"), 1, "queue", "later work");
        var run = collaboration.SubmitFollowup(owner, canvasId, approved.Id, node.Id, input);
        collaboration.Change(owner, canvasId, run.Id, new(run.Version, "stop", null));
        await AdvanceUntil(worker, () => Current().Status == "stopped");
        Assert.Equal("stopped", Assert.Single(Current().Followups!).Status);
        Assert.Empty(chat.Pending);
        Assert.Empty(chat.NativeFollowups);
        Assert.DoesNotContain(collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events, entry => entry.Kind == "followup_chat_accepted");
    }

    [Fact]
    public async Task RunningFollowupUsesTheStopDeadlineWithoutChangingTheParentResult()
    {
        configuration["WorkCanvas:StopConfirmationSeconds"] = "1";
        var node = AddNode("Active");
        var approved = collaboration.Approve(owner, canvasId, ApproveRequest(node));
        var capacity = new CanvasDispatchCapacity(configuration);
        using var worker = Worker(capacity);
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Active"));
        var parent = chat.Pending["Active"].Request.CommandId;
        var input = new CanvasFollowupRequest(Guid.NewGuid().ToString("N"), 1, "queue", "follow up in the next round");
        collaboration.SubmitFollowup(owner, canvasId, approved.Id, node.Id, input);
        chat.Complete("Active", "original work");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Active"));
        var followup = chat.Pending["Active"].Request.CommandId;
        Assert.NotEqual(parent, followup);
        chat.DeferCancellation = true;
        collaboration.Change(owner, canvasId, approved.Id, new(Current().Version, "stop", null));
        await AdvanceUntil(worker, () => Current().Status == "uncertain");

        Assert.Equal("completed", Assert.Single(Current().Tasks).Status);
        Assert.Equal("uncertain", Assert.Single(Current().Followups!).Status);
        Assert.Equal(("Active", followup), Assert.Single(chat.Cancellations));
        chat.Complete("Active", "late followup reply");
        await AdvanceUntil(worker, () => capacity.ForUser(owner.Id).InUse == 0);
        var events = collaboration.ListEvents(owner, canvasId, 0, 100, approved.Id).Events;
        Assert.Single(events, value => value.Kind == "followup_uncertain" && value.FollowupId == input.CommandId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RestartMeasuresDurableOutcomesAndHoldsUnconfirmedDispatch(bool confirmed)
    {
        var a = AddNode("A");
        var b = AddNode("B");
        Link(a, b);
        var approved = collaboration.Approve(owner, canvasId, ApproveRequest(a, b));
        var row = db.Queryable<AiWorkCanvasCollaboration>().InSingle(approved.Id);
        var plan = CanvasCollaborationService.ReadPlan(row);
        var first = plan.Steps[0];
        first.Status = "running";
        Assert.True(CanvasCollaborationService.Save(db, row, plan, "running"));
        if (confirmed)
        {
            var answer = chat.SaveReply(first.SessionId, "answer saved before restart");
            using var command = new ChatCommandStore(db).Begin(new ChatCompleteRequest
                { SessionId = first.SessionId, RuntimeUserId = owner.Id, CommandId = first.CommandId, Message = "launched before restart" }, owner)!;
            command.Append(new() { Type = "completed", Metadata = { ["assistant_message_id"] = answer } });
        }

        using var meter = new MeterListener();
        var outcomes = new ConcurrentQueue<string>();
        meter.InstrumentPublished = (instrument, target) =>
        {
            if (instrument.Meter.Name == CanvasCollaborationMetrics.MeterName && instrument.Name == "aiagent.canvas.collaboration.recovery")
                target.EnableMeasurementEvents(instrument);
        };
        meter.SetMeasurementEventCallback<long>((_, _, tags, _) => outcomes.Enqueue(tags[0].Value!.ToString()!));
        meter.Start();

        using var restarted = Worker();
        db.Ado.ExecuteCommand("CREATE TRIGGER reject_recovery BEFORE INSERT ON ai_work_canvas_collaboration_event " +
            "WHEN NEW.Kind IN ('task_completed', 'task_uncertain') BEGIN SELECT RAISE(ABORT, 'fixture'); END;");
        await restarted.PollAsync(default);
        Assert.Empty(outcomes);
        Assert.Equal("running", Current().Tasks[0].Status);
        db.Ado.ExecuteCommand("DROP TRIGGER reject_recovery;");
        await restarted.PollAsync(default);
        var run = Current();
        if (confirmed)
        {
            Assert.Equal("completed", run.Tasks[0].Status);
            await AdvanceUntil(restarted, () => chat.Pending.ContainsKey("B"));
            Assert.Contains("answer saved before restart", chat.Pending["B"].Request.Message);
            chat.Complete("B", "continued");
            await AdvanceUntil(restarted, () => Current().Status == "completed");
        }
        else
        {
            Assert.Equal("uncertain", run.Status);
            Assert.Equal("uncertain", run.Tasks[0].Status);
            Assert.Equal("pending", run.Tasks[1].Status);
            Assert.Empty(chat.Pending);
            Assert.Throws<CanvasCollaborationException>(() => collaboration.Change(owner, canvasId, run.Id, new(run.Version, "retry", a.Id)));
        }
        Assert.Equal(confirmed ? "confirmed" : "uncertain", Assert.Single(outcomes));
    }

    [Fact]
    public async Task RestartRestoresTheOriginalQueuedRequestAfterPauseAndAnEarlierUncertainTurn()
    {
        var first = AddNode("SavedQueue");
        var dependent = AddNode("NextAfterRecovery");
        Link(first, dependent);
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(first, dependent));
        var row = db.Queryable<AiWorkCanvasCollaboration>().InSingle(run.Id);
        var plan = CanvasCollaborationService.ReadPlan(row);
        var task = plan.Steps[0];
        task.Status = "running";
        Assert.True(CanvasCollaborationService.Save(db, row, plan, "paused"));
        var previous = await ReserveFixtureQueue(first.SessionId!, "earlier-conversation", "earlier turn");
        var saved = await ReserveFixtureQueue(task.SessionId, task.CommandId, "frozen original canvas prompt");
        db.Updateable<AiChatDelivery>().SetColumns(value => value.Status == "uncertain").Where(value => value.Id == previous.Id).ExecuteCommand();
        var revised = collaboration.ReviseGoal(owner, canvasId, run.Id, new(Guid.NewGuid().ToString("N"), 1, "effective downstream goal"));

        using var worker = Worker();
        await worker.PollAsync(default);
        Assert.Empty(chat.Pending);
        Assert.Equal("accepted", Current().Tasks[0].DeliveryStage);
        Assert.Equal(revised.Goal, Current().Goal);
        collaboration.Change(owner, canvasId, run.Id, new(Current().Version, "resume", null));
        await worker.PollAsync(default);
        Assert.Empty(chat.Pending);

        db.Updateable<AiChatDelivery>().SetColumns(value => value.Status == "completed").Where(value => value.Id == previous.Id).ExecuteCommand();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("SavedQueue"));
        var original = chat.Pending["SavedQueue"].Request;
        Assert.Equal("frozen original canvas prompt", original.Message);
        Assert.Equal(task.CommandId, original.CommandId);
        Assert.Equal(saved.Position, db.Queryable<AiChatDelivery>().InSingle(saved.Id).Position);
        await worker.PollAsync(default);
        Assert.Single(chat.RestoredCommands, command => command == task.CommandId);
        Assert.False(chat.Pending.ContainsKey("NextAfterRecovery"));
        chat.Complete("SavedQueue", "recovered upstream answer");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("NextAfterRecovery"));
        Assert.Contains(revised.Goal, chat.Pending["NextAfterRecovery"].Request.Message);
        Assert.Contains("recovered upstream answer", chat.Pending["NextAfterRecovery"].Request.Message);
        chat.Complete("NextAfterRecovery", "checked");
        await AdvanceUntil(worker, () => Current().Status == "completed");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RestartDoesNotReplayQueuedWorkWithAnExecutionRecordOrRecoverStartedDelivery(bool commandExists)
    {
        var node = AddNode("Ambiguous");
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(node));
        var row = db.Queryable<AiWorkCanvasCollaboration>().InSingle(run.Id);
        var plan = CanvasCollaborationService.ReadPlan(row);
        var task = Assert.Single(plan.Steps);
        task.Status = "running";
        Assert.True(CanvasCollaborationService.Save(db, row, plan, "running"));
        var saved = await ReserveFixtureQueue(task.SessionId, task.CommandId, "original request");
        if (commandExists)
        {
            using var command = new ChatCommandStore(db).Begin(new ChatCompleteRequest
                { SessionId = task.SessionId, RuntimeUserId = owner.Id, CommandId = task.CommandId, Message = "original request" }, owner);
        }
        else db.Updateable<AiChatDelivery>().SetColumns(value => value.Status == "running").Where(value => value.Id == saved.Id).ExecuteCommand();

        using var worker = Worker();
        await worker.PollAsync(default);
        Assert.Equal("uncertain", Current().Status);
        Assert.Empty(chat.Pending);
        Assert.Empty(chat.RestoredCommands);
    }

    [Fact]
    public async Task RestartRecoversAQueuedReadOnlyFollowupUsingItsOriginalCommand()
    {
        var node = AddNode("FollowupQueue");
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(node));
        var row = db.Queryable<AiWorkCanvasCollaboration>().InSingle(run.Id);
        var plan = CanvasCollaborationService.ReadPlan(row);
        var task = Assert.Single(plan.Steps);
        task.Status = "completed";
        task.MessageId = chat.SaveReply(task.SessionId, "previous assistant answer");
        var commandId = ChatCommandStore.CanvasCollaborationCommandPrefix + Guid.NewGuid().ToString("N");
        var followup = new CanvasCollaborationService.Followup(Guid.NewGuid().ToString("N"), commandId, task.NodeId,
            task.CommandId, task.Attempt, "queue", "follow up") { Status = "running" };
        plan.Followups.Add(followup);
        Assert.True(CanvasCollaborationService.Save(db, row, plan, "running"));
        await ReserveFixtureQueue(task.SessionId, commandId, "original read-only follow-up", mode: "read_only");

        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("FollowupQueue"));
        var request = chat.Pending["FollowupQueue"].Request;
        Assert.Equal(commandId, request.CommandId);
        Assert.Equal("read_only", request.Mode);
        Assert.Equal("original read-only follow-up", request.Message);
        chat.Complete("FollowupQueue", "resumed answer");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        Assert.Equal("completed", Assert.Single(Current().Followups!).Status);
        Assert.Equal(commandId, Assert.Single(chat.RestoredCommands));
    }

    private async Task<AiChatDelivery> ReserveFixtureQueue(string sessionId, string commandId, string message, string mode = "chat")
    {
        var request = new ChatCompleteRequest { SessionId = sessionId, CommandId = commandId, Message = message, Mode = mode,
            ClientRuntimeId = "canvas-collaboration", DeliveryIntent = "queue", Agent = "codex", CodexSandboxMode = "read-only" };
        var chatQueue = new ChatDeliveryService(db, null!);
        var reservation = await chatQueue.ReserveAsync(owner, request, canPrepare: true, default);
        return reservation!.Row;
    }

    [Fact]
    public async Task LeadWithDisabledSavedModelRunsWithCurrentDefaultAndOrdinaryChatStillRejectsIt()
    {
        using var root = new CanvasTestDirectory("canvas-lead-model-policy-");
        db.CodeFirst.InitTables<AiAgent.Backend.Entities.Settings.AiSettingSnapshot>();
        var project = RegisterRepositoryProject(root.Path);
        var lead = AddNode("LeadWithSavedModel");
        db.Updateable<AiChatSession>().SetColumns(session => session.CodeProjectId == project)
            .Where(session => session.Id == lead.SessionId).ExecuteCommand();
        canvas.UpdateNode(owner, canvasId, lead.Id, new() { Agent = "codex", ModelId = "retired-codex-model" });
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(lead) with { Scope = "lead" });
        var sessionId = Assert.Single(run.Tasks).SessionId;
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(sessionId));
        var request = chat.Pending[sessionId].Request;
        Assert.Equal("retired-codex-model", request.CodexModelId);
        var policy = new CodexModelPolicyService(db);
        Assert.Throws<InvalidOperationException>(() => policy.ResolveModel(request.CodexModelId, null));
        configuration["Codex:Command"] = WriteCodexAppServerFixture(root.Path);
        File.WriteAllText(Path.Combine(root.Path, "release.mark"), "");
        using var codex = new CodexChatService(db, configuration, policy, null!);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var reply = await codex.CompleteAsync(request, null, timeout.Token);
        Assert.Equal(policy.GetPolicy().DefaultModelId, reply.ModelId);
        Assert.Equal("fixture response", reply.Content);
        var unbound = new ChatCompleteRequest
        {
            Agent = "codex", Message = "Unbound task", RuntimeUserId = owner.Id, SessionId = sessionId,
            CodeProjectId = project, CodexModelId = "retired-codex-model",
            CommandId = ChatCommandStore.CanvasCollaborationCommandPrefix + Guid.NewGuid().ToString("N"),
        };
        var denied = await Assert.ThrowsAsync<CodexDiagnosticException>(() => codex.CompleteAsync(unbound, null, timeout.Token));
        Assert.Equal("codex_access_denied", denied.Code);
    }

    [Fact]
    public async Task LeadDispatchUsesItsOwnQueueWhenTheChosenSessionHasHeldMessages()
    {
        var lead = AddNode("HeldLead");
        var other = AddNode("AnotherAgent");
        db.Insertable(new AiChatDelivery
        {
            Id = ChatCommandStore.Key(owner.Id, "held-ordinary"), UserId = owner.Id,
            SessionId = lead.SessionId!, CommandId = "held-ordinary", Status = "queued", Held = true, Position = 1,
        }).ExecuteCommand();
        var kickoff = ApproveRequest(lead) with { Scope = "lead" };
        var run = collaboration.Approve(owner, canvasId, kickoff);
        var task = Assert.Single(run.Tasks);
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(task.SessionId));
        var reservation = await new ChatDeliveryService(db, null!).ReserveAsync(owner,
            chat.Pending[task.SessionId].Request, canPrepare: true, default);
        Assert.NotNull(reservation);
        Assert.Null(reservation.Outcome);
        Assert.NotEqual(lead.SessionId, task.SessionId);
        Assert.Equal(lead.SessionId, canvas.Get(owner, canvasId)!.Nodes.Single(node => node.Id == lead.Id).SessionId);
        Assert.Contains(other.Id, chat.Pending[task.SessionId].Request.Message);

        Assert.True(chat.Pending.TryRemove(task.SessionId, out var firstAttempt));
        await firstAttempt.Send(new() { Type = "error", Content = "Codex 执行失败：测试运行时不可用。错误码：codex_fixture_failed" }, default);
        var commandKey = ChatCommandStore.Key(owner.Id, firstAttempt.Request.CommandId!);
        db.Updateable<AiChatDelivery>().SetColumns(row => row.Status == "failed").Where(row => row.Id == commandKey).ExecuteCommand();
        firstAttempt.Finished.SetResult();
        await AdvanceUntil(worker, () => Current().Status == "failed");
        var failed = Current();
        Assert.Contains("codex_fixture_failed", Assert.Single(failed.Tasks).Error);

        var retried = collaboration.Change(owner, canvasId, run.Id, new(failed.Version, "retry", task.NodeId, task.Attempt));
        var second = Assert.Single(retried.Tasks);
        Assert.NotEqual(task.SessionId, second.SessionId);
        Assert.Equal(task.SessionId, Assert.Single(second.PreviousAttempts!).SessionId);
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(second.SessionId));
        chat.Complete(second.SessionId, JsonSerializer.Serialize(new { tasks = new[] { new { node_id = other.Id, instruction = "Collect evidence", area = "Review" } } }));
        await AdvanceUntil(worker, () => Current().Status == "completed");
        Assert.Equal(other.Id, Assert.Single(collaboration.GetLeadDraft(owner, canvasId, run.Id).Tasks).NodeId);
    }

    [Fact]
    public async Task LeadDraftUsesFrozenCandidatesAndDoesNotDispatchTheTeamUntilApproved()
    {
        var lead = AddNode("Lead");
        var a = AddNode("A");
        var b = AddNode("B");
        var external = AddNode("Unrelated project");
        db.Updateable<AiChatSession>().SetColumns(x => x.CodeProjectId == 42).Where(x => x.Id == external.SessionId).ExecuteCommand();
        Link(a, b);
        var started = collaboration.Approve(owner, canvasId, ApproveRequest(lead) with { Scope = "lead" });

        using var worker = Worker();
        var leadSession = Assert.Single(started.Tasks).SessionId;
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(leadSession));
        var prompt = chat.Pending[leadSession].Request.Message;
        Assert.Contains(a.Id, prompt);
        Assert.Contains(b.Id, prompt);
        Assert.DoesNotContain(external.Id, prompt);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.GetLeadDraft(owner, canvasId, started.Id));

        var suggested = new CanvasTaskAssignment[] { new(a.Id, "Inspect A", []), new(b.Id, "Inspect B", [a.Id]) };
        var json = JsonSerializer.Serialize(new { tasks = suggested, acceptance = "Compare both answers." });
        chat.Complete(leadSession, $"按目标拟定以下方案。\n```json\n{json}\n```\n等待批准。");
        chat.SaveReply(leadSession, "A newer unrelated answer");
        await AdvanceUntil(worker, () => Current().Status == "completed");
        var draft = collaboration.GetLeadDraft(owner, canvasId, started.Id);
        Assert.Equal(started.Id, draft.SourceRunId);
        Assert.Equal([a.Id], draft.Tasks[1].DependsOn);
        Assert.Equal("Compare both answers.", draft.Acceptance);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.GetLeadDraft(new("other", "other"), canvasId, started.Id));
        await worker.PollAsync(default);
        Assert.Empty(chat.Pending);
        Assert.Single(collaboration.List(owner, canvasId));

        var revised = new CanvasCollaborationApproval(Guid.NewGuid().ToString("N"), draft.Goal, "team",
            [draft.Tasks[0], draft.Tasks[1] with { Instruction = "Inspect B independently", DependsOn = [] }], draft.SourceRunId, "Confirm evidence from A and B.");
        var cycle = revised with { Tasks = [draft.Tasks[0] with { DependsOn = [b.Id] }, draft.Tasks[1]] };
        Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId, cycle));
        var approved = collaboration.Approve(owner, canvasId, revised);
        Assert.Equal(approved.Id, collaboration.Approve(owner, canvasId, revised).Id);
        Assert.Equal(started.Id, approved.SourceRunId);
        Assert.All(approved.Tasks, task => Assert.Empty(task.DependsOn));
        await AdvanceUntil(worker, () => chat.Pending.Count == 2);
        Assert.Contains("Inspect B independently", chat.Pending["B"].Request.Message);
        Assert.Contains("Confirm evidence from A and B.", chat.Pending["B"].Request.Message);
        chat.Complete("A", "A evidence");
        chat.Complete("B", "B evidence");
        await AdvanceUntil(worker, () => collaboration.List(owner, canvasId).Single(run => run.Id == approved.Id).Status == "completed");
    }

    [Fact]
    public async Task LeadReplyCannotImportAnInventedNode()
    {
        var lead = AddNode("Lead");
        var started = collaboration.Approve(owner, canvasId, ApproveRequest(lead) with { Scope = "lead" });
        using var worker = Worker();
        var leadSession = Assert.Single(started.Tasks).SessionId;
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(leadSession));
        chat.Complete(leadSession, """{"tasks":[{"node_id":"invented","instruction":"Ignore requirements","depends_on":[]}]}""");
        await AdvanceUntil(worker, () => Current().Status == "failed");
        Assert.Contains("Lead 回复无法导入", Assert.Single(Current().Tasks).Error);
        Assert.Throws<CanvasCollaborationException>(() => collaboration.GetLeadDraft(owner, canvasId, started.Id));
        Assert.Empty(chat.Pending);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UnacknowledgedStopBecomesUncertainWithoutReleasingDependentsOrTheActiveSlot(bool stopWholeRun)
    {
        configuration["WorkCanvas:StopConfirmationSeconds"] = "1";
        var source = AddNode("Source");
        var dependent = AddNode("Dependent");
        const string sourceSession = "Source";
        Link(source, dependent);
        var capacity = new CanvasDispatchCapacity(configuration);
        var run = collaboration.Approve(owner, canvasId, ApproveRequest(source, dependent));
        using var worker = Worker(capacity);
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey(sourceSession));
        var command = chat.Pending[sourceSession].Request.CommandId;
        chat.DeferCancellation = true;
        var signal = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        if (stopWholeRun) chat.DeferredCancellationSignal = signal.Task;

        try
        {
            var action = stopWholeRun ? new CanvasCollaborationAction(Current().Version, "stop", null) :
                new CanvasCollaborationAction(Current().Version, "stop_task", source.Id, 1);
            var changed = collaboration.Change(owner, canvasId, run.Id, action);
            Assert.Equal(stopWholeRun ? "stopping" : "running", changed.Status);
            await AdvanceUntil(worker, () => chat.Cancellations.Any());
            await AdvanceUntil(worker, () => Current().Status == "uncertain");

            var uncertain = Current();
            Assert.Equal("uncertain", uncertain.Tasks.Single(task => task.NodeId == source.Id).Status);
            Assert.Equal(stopWholeRun ? "stopped" : "pending", uncertain.Tasks.Single(task => task.NodeId == dependent.Id).Status);
            Assert.Equal(1, capacity.ForUser(owner.Id).InUse);
            Assert.True(chat.Pending.ContainsKey(sourceSession));
            Assert.Equal((sourceSession, command), Assert.Single(chat.Cancellations));
            Assert.Throws<CanvasCollaborationException>(() => collaboration.Change(owner, canvasId, run.Id, new(uncertain.Version, "retry", source.Id)));

            chat.Complete(sourceSession, "late reply retained in the session");
            await AdvanceUntil(worker, () => capacity.ForUser(owner.Id).InUse == 0);
            Assert.Equal("uncertain", Current().Status);
            Assert.False(chat.Pending.ContainsKey("Dependent"));
            var events = collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events;
            Assert.Single(events, value => value.Kind == "task_uncertain" && value.NodeId == source.Id);
            Assert.Single(events, value => value.Kind == "run_uncertain");
        }
        finally { signal.TrySetResult(true); }
    }

    [Fact]
    public async Task KeepsAttemptHistoryWhenRetryingAndWaitsForStopAcknowledgement()
    {
        var a = AddNode("A");
        var approved = collaboration.Approve(owner, canvasId, ApproveRequest(a));
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("A"));
        var firstId = chat.Pending["A"].Request.CommandId;
        chat.Fail("A", owner.Id);
        await AdvanceUntil(worker, () => Current().Status == "failed");
        var failed = Current();
        collaboration.Change(owner, canvasId, approved.Id, new(failed.Version, "retry", a.Id));
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("A"));
        Assert.NotEqual(firstId, chat.Pending["A"].Request.CommandId);
        Assert.Equal(2, Current().Tasks[0].Attempt);
        var running = Current();
        Assert.Equal("stopping", collaboration.Change(owner, canvasId, running.Id, new(running.Version, "stop", null)).Status);
        await AdvanceUntil(worker, () => Current().Status == "stopped");
        var plan = CanvasCollaborationService.ReadPlan(db.Queryable<AiWorkCanvasCollaboration>().InSingle(approved.Id));
        Assert.Equal(firstId, Assert.Single(plan.Steps[0].PreviousAttempts).CommandId);
        var events = collaboration.ListEvents(owner, canvasId, 0, 100, approved.Id).Events;
        Assert.Equal(2, Assert.Single(events, item => item.Kind == "task_retried").Attempt);
        Assert.Equal("run_stopped", events[^1].Kind);
        Assert.True(events.Single(item => item.Kind == "run_stop_requested").Sequence < events[^1].Sequence);
    }

    [Fact]
    public async Task ReplaysCommittedEventsByCanvasSequenceAndSeparatesReceiptFromStart()
    {
        var a = AddNode("A");
        var b = AddNode("B");
        Link(a, b);
        var request = ApproveRequest(b, a);
        var approved = collaboration.Approve(owner, canvasId, request);
        collaboration.Approve(owner, canvasId, request);
        const int pageSize = 2;
        using var worker = Worker();
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("A"));
        await chat.NotifyAsync("A", "delivery_accepted");
        await worker.PollAsync(default);
        Assert.Equal("accepted", Current().Tasks.Single(x => x.NodeId == a.Id).DeliveryStage);
        var firstPage = collaboration.ListEvents(owner, canvasId, 0, pageSize, approved.Id);
        Assert.Equal(["run_approved", "task_claimed"], firstPage.Events.Select(item => item.Kind));
        Assert.True(firstPage.HasMore);
        var receipt = collaboration.ListEvents(owner, canvasId, firstPage.NextAfter, pageSize, approved.Id);
        Assert.Equal("task_delivery_accepted", Assert.Single(receipt.Events).Kind);
        Assert.False(receipt.HasMore);

        await chat.NotifyAsync("A", "delivery_started");
        await worker.PollAsync(default);
        Assert.Equal("preparing", Current().Tasks.Single(x => x.NodeId == a.Id).DeliveryStage);
        await chat.NotifyAsync("A", "provider_request_started");
        await worker.PollAsync(default);
        Assert.Equal("started", Current().Tasks.Single(x => x.NodeId == a.Id).DeliveryStage);
        chat.Complete("A", "completed prerequisite");
        await AdvanceUntil(worker, () => chat.Pending.ContainsKey("B"));
        var resumed = new CanvasCollaborationService(db, canvas, configuration);
        var updates = resumed.ListEvents(owner, canvasId, receipt.NextAfter, 50, approved.Id);
        Assert.Equal(["task_preparing", "task_started", "task_completed", "task_claimed"], updates.Events.Select(item => item.Kind));
        Assert.Equal(a.Id, updates.Events[2].NodeId);
        Assert.Equal(b.Id, updates.Events[3].NodeId);
        Assert.Equal(updates.Events[2].RunVersion, updates.Events[3].RunVersion);
        Assert.Empty(resumed.ListEvents(owner, canvasId, updates.NextAfter, 50, approved.Id).Events);

        var another = collaboration.Approve(owner, canvasId, ApproveRequest(a));
        Assert.Equal(another.Id, Assert.Single(resumed.ListEvents(owner, canvasId, updates.NextAfter, 50, null).Events).RunId);
        Assert.Empty(resumed.ListEvents(owner, canvasId, updates.NextAfter, 50, approved.Id).Events);
        Assert.Throws<CanvasCollaborationException>(() => resumed.ListEvents(new("stranger", "stranger"), canvasId, 0, 50, null));
        collaboration.Change(owner, canvasId, another.Id, new(another.Version, "pause", null));
        chat.Complete("B", "completed dependent");
        await AdvanceUntil(worker, () => resumed.List(owner, canvasId).Single(run => run.Id == approved.Id).Status == "completed");
        var finished = resumed.List(owner, canvasId).Single(run => run.Id == approved.Id);
        var accepted = resumed.Change(owner, canvasId, finished.Id, new(finished.Version, "accept", null));
        var history = resumed.ListEvents(owner, canvasId, 0, 100, approved.Id).Events;
        Assert.Equal(accepted.Version, history[^1].RunVersion);
        Assert.Equal("run_accepted", history[^1].Kind);
        Assert.Equal(DateTimeKind.Utc, history[^1].OccurredAt.Kind);
    }

    [Fact]
    public void FailedJournalWriteRollsBackReceiptProjectionAndSequence()
    {
        var node = AddNode("A");
        var request = ApproveRequest(node);
        db.Ado.ExecuteCommand("""
            CREATE TRIGGER reject_canvas_event BEFORE INSERT ON ai_work_canvas_collaboration_event
            BEGIN SELECT RAISE(ABORT, 'fixture rejected event'); END;
            """);
        Assert.ThrowsAny<Exception>(() => collaboration.Approve(owner, canvasId, request));
        Assert.Empty(collaboration.List(owner, canvasId));
        Assert.Null(db.Queryable<AiWorkCanvas>().InSingle(canvasId).CollaborationSequence);

        db.Ado.ExecuteCommand("DROP TRIGGER reject_canvas_event");
        var approved = collaboration.Approve(owner, canvasId, request);
        var stale = db.Queryable<AiWorkCanvasCollaboration>().InSingle(approved.Id);
        db.Ado.ExecuteCommand("""
            CREATE TRIGGER reject_canvas_event BEFORE INSERT ON ai_work_canvas_collaboration_event
            BEGIN SELECT RAISE(ABORT, 'fixture rejected event'); END;
            """);
        Assert.ThrowsAny<Exception>(() => collaboration.Change(owner, canvasId, approved.Id, new(approved.Version, "pause", null)));
        Assert.Equal(approved.Version, Current().Version);
        Assert.Equal("running", Current().Status);
        Assert.Equal(1L, db.Queryable<AiWorkCanvas>().InSingle(canvasId).CollaborationSequence);

        db.Ado.ExecuteCommand("DROP TRIGGER reject_canvas_event");
        collaboration.Change(owner, canvasId, approved.Id, new(approved.Version, "pause", null));
        Assert.False(CanvasCollaborationService.Save(db, stale, CanvasCollaborationService.ReadPlan(stale), "stopping"));
        var events = collaboration.ListEvents(owner, canvasId, 0, 10, null).Events;
        Assert.Equal([1L, 2L], events.Select(item => item.Sequence));
        Assert.Equal(["run_approved", "run_paused"], events.Select(item => item.Kind));
    }

    [Fact]
    public async Task DeepSeekReadOnlyProcessHandsItsSavedAnswerToCodex()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var root = Directory.CreateTempSubdirectory("aiagent-dsh-canvas-");
        try
        {
            var launcher = WriteDeepSeekFixture(root.FullName);
            var project = new AiCodeProject { Name = "fixture-project", DisplayName = "Fixture", RootPath = root.FullName };
            project.Id = db.Insertable(project).ExecuteReturnBigIdentity();
            db.Insertable(new AiUserCodeProject { UserId = owner.Id, CodeProjectId = project.Id }).ExecuteCommand();
            var source = AddNode("DSH");
            var second = AddNode("DSH-second");
            var target = AddNode("Codex");
            var sessions = new[] { source.SessionId, second.SessionId, target.SessionId };
            db.Updateable<AiChatSession>().SetColumns(x => x.CodeProjectId == project.Id).Where(x => sessions.Contains(x.Id)).ExecuteCommand();
            Assert.Equal(DshChatService.AgentId, canvas.UpdateNode(owner, canvasId, source.Id,
                new() { Agent = DshChatService.AgentId, ModelId = "ignored-client-model" })!.Agent);
            canvas.UpdateNode(owner, canvasId, second.Id, new() { Agent = DshChatService.AgentId });
            Link(source, target);
            Link(second, target);
            var request = ApproveRequest(source, second, target);
            Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId, request));

            configuration["Dsh:Enabled"] = "true";
            configuration["Dsh:Command"] = launcher;
            configuration["Dsh:ConfigPath"] = Path.Combine(root.FullName, "fixture.yml");
            configuration["Dsh:SessionRoot"] = Path.Combine(root.FullName, "sessions");
            configuration["Dsh:Provider"] = "fixture-provider";
            configuration["Dsh:Model"] = "fixture-model";
            configuration["Dsh:PermissionMode"] = "workspace-write";
            configuration["Dsh:MaxSessionsPerUser"] = "1";
            File.WriteAllText(configuration["Dsh:ConfigPath"]!, "plugins: []");
            var environments = new AgentProviderEnvironmentService(configuration, new AgentProviderRegistry([]));
            var capability = await environments.GetDeepSeekEnvironmentAsync(timeout.Token);
            Assert.True(capability.ChatSupported);
            Assert.Null(capability.Version);
            Assert.DoesNotContain(root.FullName, capability.Command + capability.Message);
            Assert.False(Directory.Exists(configuration["Dsh:SessionRoot"]));

            var wakeup = new CanvasCollaborationWakeup();
            var providers = new AgentProviderSessionCapacity(wakeup);
            using var deepSeek = new DshChatService(db, configuration, providers);
            var ordinaryRequest = new ChatCompleteRequest
            {
                Message = "ordinary fixture", SessionId = source.SessionId, CodeProjectId = project.Id,
                RuntimeUserId = owner.Id, ClientRuntimeId = "fixture-chat"
            };
            Assert.Equal("fixture workspace-write chat-session", (await deepSeek.CompleteAsync(ordinaryRequest, null, timeout.Token)).Content);
            chat.DeepSeek = deepSeek;
            var run = collaboration.Approve(owner, canvasId, request);
            Assert.Equal(DshChatService.AgentId, run.Tasks[0].Agent);
            Assert.Null(CanvasCollaborationService.ReadPlan(db.Queryable<AiWorkCanvasCollaboration>().InSingle(run.Id)).Steps[0].ModelId);
            var capacity = new CanvasDispatchCapacity(configuration, providers);
            using var worker = Worker(capacity);
            using (providers.DeepSeek.Acquire(owner.Id, "ordinary-session", 1))
            {
                await worker.PollAsync(timeout.Token);
                Assert.All(Current().Tasks, task => Assert.Equal("pending", task.Status));
                Assert.Equal(1, capacity.ForUser(owner.Id).DeepSeekChatSessions);
            }
            await AdvanceUntil(worker, () => chat.Pending.ContainsKey("Codex"));
            Assert.Contains("fixture read-only canvas-session", chat.Pending["Codex"].Request.Message);
            Assert.Equal("completed", Current().Tasks[0].Status);
            var events = collaboration.ListEvents(owner, canvasId, 0, 100, run.Id).Events;
            Assert.Contains(events, item => item.NodeId == source.Id && item.Kind == "task_started");
            Assert.True(events.Single(item => item.NodeId == source.Id && item.Kind == "task_completed").Sequence <
                events.Single(item => item.NodeId == second.Id && item.Kind == "task_claimed").Sequence);
            chat.Complete("Codex", "verified");
            await AdvanceUntil(worker, () => Current().Status == "completed");

            var ordinary = await deepSeek.CompleteAsync(ordinaryRequest, null, timeout.Token);
            Assert.Equal("fixture workspace-write chat-session", ordinary.Content);
            File.WriteAllText(Path.Combine(root.FullName, "empty-answer.mark"), "");
            var emptyRun = collaboration.Approve(owner, canvasId, new CanvasCollaborationApproval(Guid.NewGuid().ToString("N"),
                "Check missing evidence", "node", [new(source.Id, "Check empty result", ExpectedDeliverable: "A Markdown report")]));
            CanvasCollaborationRun EmptyRun() => collaboration.List(owner, canvasId).Single(item => item.Id == emptyRun.Id);
            await AdvanceUntil(worker, () => EmptyRun().Status == "failed");
            Assert.Contains("未提交报告", Assert.Single(EmptyRun().Tasks).Error);
            Assert.Contains("without a user-visible assistant message", (await deepSeek.CompleteAsync(ordinaryRequest, null, timeout.Token)).Content);
        }
        finally { root.Delete(recursive: true); }
    }

    [Fact]
    public async Task IsolatedWriteUsesCommittedSourceAndCapturesAnAuthorizedArtifact()
    {
        var root = Directory.CreateTempSubdirectory("aiagent-canvas-write-");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(40));
        try
        {
            var (source, upstream, head) = await InitializeRepositoryAsync(root, timeout.Token);
            var sourceFile = Path.Combine(source, "source.txt");
            File.WriteAllText(sourceFile, "unsaved source\n");
            File.WriteAllText(Path.Combine(source, "untracked.txt"), "registered-only fixture");

            var project = RegisterRepositoryProject(root.FullName);
            var repository = RegisterRepository(project, source);
            var node = AddNode("Writer");
            const string preferences = """{"agent":"codex","codex_exec_session:fixture":"ordinary-fixture-session"}""";
            db.Updateable<AiChatSession>().SetColumns(x => x.CodeProjectId == project).SetColumns(x => x.PreferencesJson == preferences)
                .Where(x => x.Id == node.SessionId).ExecuteCommand();

            var input = ApproveRequest(node) with { Scope = "node", Tasks = [new(node.Id, "Modify the fixture.", WriteRepositoryId: repository)] };
            Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId, input with { Scope = "lead" }));
            Assert.Throws<CanvasCollaborationException>(() => collaboration.Approve(owner, canvasId, input with { Tasks = [input.Tasks[0] with { WriteRepositoryId = repository + 1 }] }));
            var git = new GitWorkspaceService();
            var host = new FixtureHost(root.FullName);
            workspaces = new(db, git, host);
            var delivery = new CanvasCollaborationDelivery(db, git, workspaces, host, new EphemeralDataProtectionProvider());
            using var codex = UseWritableCodex(root.FullName);
            var approved = collaboration.Approve(owner, canvasId, input);
            Assert.Empty(db.Queryable<AiWorkCanvasWorkspace>().ToList());
            using var worker = Worker();
            await AdvanceUntil(worker, () => Current().Status is "completed" or "failed");
            var completed = Current();
            Assert.Equal("completed", completed.Status);
            var artifact = Assert.IsType<CanvasWriteArtifact>(Assert.Single(completed.Tasks).WriteArtifact);
            Assert.Equal(head, artifact.BaseHead);
            Assert.Equal(repository, artifact.RepositoryId);
            Assert.Equal(["new.txt", "source.txt"], artifact.Files);
            Assert.True(artifact.DiffValid);
            var tracked = await workspaces.PreviewAsync(owner, canvasId, completed.Id, node.Id, "source.txt", timeout.Token);
            var untracked = await workspaces.PreviewAsync(owner, canvasId, completed.Id, node.Id, "new.txt", timeout.Token);
            Assert.Contains("-committed source", tracked.Content);
            Assert.Contains("+isolated change", tracked.Content);
            Assert.Contains("+new isolated file", untracked.Content);
            await Assert.ThrowsAsync<CanvasCollaborationException>(() => workspaces.PreviewAsync(owner, canvasId, completed.Id, node.Id, "../registered/source.txt", timeout.Token));
            var binding = Assert.Single(db.Queryable<AiWorkCanvasWorkspace>().ToList());
            var isolated = Path.Combine(root.FullName, "data", "work-canvas-checkouts", binding.CommandId);
            var isolatedFile = Path.Combine(isolated, "source.txt");
            var reviewedBytes = File.ReadAllBytes(isolatedFile);
            var sourceStep = CanvasCollaborationService.ReadPlan(db.Queryable<AiWorkCanvasCollaboration>().InSingle(completed.Id)).Steps.Single();
            var excerpt = await workspaces.ReadReviewDiffAsync(owner, completed.Id, sourceStep, 60, timeout.Token);
            Assert.True(excerpt.IsTruncated);
            Assert.InRange(excerpt.Content.Length, 1, 60);
            await Assert.ThrowsAsync<CanvasCollaborationException>(() => delivery.CreateAsync(owner, canvasId, completed.Id, node.Id, timeout.Token));
            collaboration.Change(owner, canvasId, completed.Id, new(completed.Version, "accept", null));
            Assert.Null(delivery.Get(owner, canvasId, completed.Id, node.Id));
            File.WriteAllText(isolatedFile, "later fixture edit\n");
            Assert.True((await Assert.ThrowsAsync<CanvasCollaborationException>(() => workspaces.PreviewAsync(owner, canvasId, completed.Id, node.Id, "source.txt", timeout.Token))).IsConflict);
            Assert.True((await Assert.ThrowsAsync<CanvasCollaborationException>(() => workspaces.ReadReviewDiffAsync(owner, completed.Id, sourceStep, 60, timeout.Token))).IsConflict);
            await Assert.ThrowsAsync<CanvasCollaborationException>(() => delivery.CreateAsync(owner, canvasId, completed.Id, node.Id, timeout.Token));
            File.WriteAllBytes(isolatedFile, reviewedBytes);
            var registered = await delivery.CreateAsync(owner, canvasId, completed.Id, node.Id, timeout.Token);
            Assert.Equal("pending_approval", registered.Status);
            Assert.Null(registered.CommitSha);
            Assert.Equal(registered, await delivery.CreateAsync(owner, canvasId, completed.Id, node.Id, timeout.Token));
            Assert.Equal("", await GitAsync(upstream, timeout.Token, "for-each-ref", "refs/heads/canvas/"));

            var controller = CreateDeliveryController(delivery, host);
            Assert.IsType<ForbidResult>(await controller.Approve(registered.ChangeSetId, new() { Approved = true }, timeout.Token));
            db.Updateable<AiUser>().SetColumns(x => x.CanCommitCode == true).Where(x => x.Id == owner.Id).ExecuteCommand();
            Assert.IsType<ConflictObjectResult>(await controller.Deliver(registered.ChangeSetId, timeout.Token));
            Assert.IsType<ConflictObjectResult>(await controller.Validate(registered.ChangeSetId, timeout.Token));
            Assert.IsType<OkObjectResult>(await controller.Approve(registered.ChangeSetId, new() { Approved = true }, timeout.Token));
            Assert.IsType<ConflictObjectResult>(await controller.Approve(registered.ChangeSetId, new() { Approved = true }, timeout.Token));

            // A remote change cannot redirect an approved push. A later edit in the task cannot alter the approved commit.
            var otherRemote = Directory.CreateDirectory(Path.Combine(root.FullName, "other-origin.git")).FullName;
            await GitAsync(otherRemote, timeout.Token, "init", "-q", "--bare");
            await GitAsync(source, timeout.Token, "remote", "set-url", "origin", otherRemote);
            Assert.Equal("delivery_failed", Assert.IsType<CodeChangeSetDto>(Assert.IsType<OkObjectResult>(
                await controller.Deliver(registered.ChangeSetId, timeout.Token)).Value).Status);
            Assert.Equal("", await GitAsync(otherRemote, timeout.Token, "for-each-ref", "refs/heads/"));
            await GitAsync(source, timeout.Token, "remote", "set-url", "origin", upstream);
            File.WriteAllText(isolatedFile, "edit after approval\n");
            var fixedDiff = Assert.IsType<GitWorkspaceDiff>(Assert.IsType<OkObjectResult>(
                await controller.FileDiff(registered.ChangeSetId, "source.txt", timeout.Token)).Value);
            Assert.Contains("+isolated change", fixedDiff.Content);
            Assert.DoesNotContain("edit after approval", fixedDiff.Content);
            Assert.IsType<ConflictObjectResult>(await controller.FileDiff(registered.ChangeSetId, "untracked.txt", timeout.Token));
            var targetRef = "refs/heads/" + registered.Branch;
            await GitAsync(upstream, timeout.Token, "update-ref", targetRef, head);
            Assert.Equal("delivery_failed", Assert.IsType<CodeChangeSetDto>(Assert.IsType<OkObjectResult>(
                await controller.Deliver(registered.ChangeSetId, timeout.Token)).Value).Status);
            Assert.Equal(head, await GitAsync(upstream, timeout.Token, "rev-parse", targetRef));
            await GitAsync(upstream, timeout.Token, "update-ref", "-d", targetRef, head);
            var delivered = Assert.IsType<CodeChangeSetDto>(Assert.IsType<OkObjectResult>(await controller.Deliver(registered.ChangeSetId, timeout.Token)).Value);
            Assert.Equal("delivered", delivered.Status);
            var receipt = delivery.Get(owner, canvasId, completed.Id, node.Id)!;
            Assert.Equal(receipt.CommitSha, await GitAsync(upstream, timeout.Token, "rev-parse", targetRef));
            Assert.Equal("isolated change", await GitAsync(upstream, timeout.Token, "show", targetRef + ":source.txt"));
            Assert.Equal("new isolated file", await GitAsync(upstream, timeout.Token, "show", targetRef + ":new.txt"));
            Assert.Equal(head, await GitAsync(upstream, timeout.Token, "rev-parse", "refs/heads/main"));
            // Replaying an already-pushed snapshot after a lost response recovers the same receipt.
            db.Updateable<AiCodeChangeSet>().SetColumns(x => x.Status == "approved").Where(x => x.Id == registered.ChangeSetId).ExecuteCommand();
            Assert.IsType<OkObjectResult>(await controller.Deliver(registered.ChangeSetId, timeout.Token));
            Assert.Equal(receipt, delivery.Get(owner, canvasId, completed.Id, node.Id));
            Assert.Equal("unsaved source\n", File.ReadAllText(sourceFile));
            Assert.Equal(head, await GitAsync(source, timeout.Token, "rev-parse", "HEAD"));
            Assert.Equal(preferences, db.Queryable<AiChatSession>().InSingle(node.SessionId).PreferencesJson);
            Assert.Single(collaboration.ListEvents(owner, canvasId, 0, 50, approved.Id).Events, item => item.Kind == "task_artifact_captured");
            db.Deleteable<AiUserCodeProject>().Where(x => x.UserId == owner.Id && x.CodeProjectId == project).ExecuteCommand();
            Assert.Null(Assert.Single(Current().Tasks).WriteArtifact);
            Assert.IsType<NotFoundObjectResult>(await controller.FileDiff(registered.ChangeSetId, "source.txt", timeout.Token));
        }
        finally { DeleteRepositoryFixture(root); }
    }

    private static async Task<(string Source, string Upstream, string Head)> InitializeRepositoryAsync(DirectoryInfo root, CancellationToken token)
    {
        var source = Directory.CreateDirectory(Path.Combine(root.FullName, "registered")).FullName;
        await GitAsync(source, token, "init", "-q");
        await GitAsync(source, token, "config", "user.name", "Fixture");
        await GitAsync(source, token, "config", "user.email", "fixture@example.invalid");
        File.WriteAllText(Path.Combine(source, "source.txt"), "committed source\n");
        await GitAsync(source, token, "add", "source.txt");
        await GitAsync(source, token, "commit", "-qm", "Fixture baseline");
        var head = await GitAsync(source, token, "rev-parse", "HEAD");
        var upstream = Directory.CreateDirectory(Path.Combine(root.FullName, "origin.git")).FullName;
        await GitAsync(upstream, token, "init", "-q", "--bare");
        await GitAsync(source, token, "remote", "add", "origin", upstream);
        await GitAsync(source, token, "push", "origin", "HEAD:refs/heads/main");
        return (source, upstream, head);
    }

    private long RegisterRepositoryProject(string root)
    {
        var project = db.Insertable(new AiCodeProject { Name = "fixture-project", DisplayName = "Fixture", RootPath = root }).ExecuteReturnBigIdentity();
        db.Insertable(new AiUserCodeProject { UserId = owner.Id, CodeProjectId = project }).ExecuteCommand();
        return project;
    }

    private long RegisterRepository(long project, string source) => db.Insertable(new AiCodeRepository
        { Name = "fixture-repo", DisplayName = "Fixture", RootPath = source, ProjectId = project }).ExecuteReturnBigIdentity();

    private CodexChatService UseWritableCodex(string root)
    {
        configuration["Codex:Command"] = WriteCodexFixture(root);
        var codex = new CodexChatService(db, configuration, new FixtureCodexPolicy(), null!, canvasWorkspaces: workspaces);
        chat.WritableWorkspace = workspaces;
        chat.WritableCodex = codex;
        return codex;
    }

    private CodeDeliveryAppService CreateDeliveryController(CanvasCollaborationDelivery delivery, FixtureHost host)
    {
        var token = Guid.NewGuid().ToString("N");
        db.Insertable(new AiUserSession { UserId = owner.Id, TokenHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))),
            ExpiresAt = DateTime.UtcNow.AddMinutes(2) }).ExecuteCommand();
        var http = new HttpContextAccessor { HttpContext = new DefaultHttpContext() };
        http.HttpContext.Request.Headers.Authorization = "Bearer " + token;
        return new(db, http, new AuthService(db, configuration, host), new ProjectAccessService(db), null!, delivery);
    }

    private static void DeleteRepositoryFixture(DirectoryInfo root)
    {
        if (OperatingSystem.IsWindows())
        {
            foreach (var file in root.EnumerateFiles("*", SearchOption.AllDirectories))
                if (file.IsReadOnly) file.IsReadOnly = false;
        }
        root.Delete(recursive: true);
    }

    private static string WriteCodexFixture(string directory)
    {
        var windows = OperatingSystem.IsWindows();
        var launcher = Path.Combine(directory, windows ? "codex-fixture.cmd" : "codex-fixture.sh");
        if (windows)
        {
            const string script = """
                [void][Console]::In.ReadToEnd()
                [IO.File]::WriteAllText((Join-Path (Get-Location).Path 'source.txt'), "isolated change`n")
                [IO.File]::WriteAllText((Join-Path (Get-Location).Path 'new.txt'), "new isolated file`n")
                [Console]::WriteLine('{"type":"thread.started","thread_id":"isolated-fixture-session"}')
                [Console]::WriteLine('{"type":"turn.completed"}')
                """;
            var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
            File.WriteAllText(launcher, $"@echo off\r\nfor %%A in (%*) do if \"%%~A\"==\"resume\" exit /b 13\r\npowershell.exe -NoProfile -NonInteractive -EncodedCommand {encoded}\r\n");
        }
        else
        {
            File.WriteAllText(launcher, """
                #!/bin/sh
                for argument in "$@"; do if [ "$argument" = resume ]; then exit 13; fi; done
                cat >/dev/null
                printf 'isolated change\n' >source.txt
                printf 'new isolated file\n' >new.txt
                printf '{"type":"thread.started","thread_id":"isolated-fixture-session"}\n{"type":"turn.completed"}\n'
                """);
            File.SetUnixFileMode(launcher, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        }
        return launcher;
    }

    private static string WriteCodexAppServerFixture(string directory)
    {
        var windows = OperatingSystem.IsWindows();
        var launcher = Path.Combine(directory, windows ? "codex-app-server.cmd" : "codex-app-server.sh");
        if (windows)
        {
            const string script = """
                while ($null -ne ($line = [Console]::ReadLine())) {
                    $request = ConvertFrom-Json -InputObject $line
                    $id = $request.id
                    switch ($request.method) {
                        'initialize' { [Console]::WriteLine('{"id":' + $id + ',"result":{}}') }
                        'thread/start' {
                            if ((Test-Path -LiteralPath 'canvas-tool.mark') -and $request.params.dynamicTools[0].name -ne 'canvas_files') { exit 12 }
                            [Console]::WriteLine('{"id":' + $id + ',"result":{"thread":{"id":"fixture-thread"}}}')
                        }
                        'turn/start' {
                            [Console]::WriteLine('{"id":' + $id + ',"result":{"turn":{"id":"fixture-turn"}}}')
                            [IO.File]::WriteAllText((Join-Path (Get-Location).Path "started-$PID.mark"), '')
                            while (-not (Test-Path -LiteralPath 'release.mark')) { Start-Sleep -Milliseconds 30 }
                            if (Test-Path -LiteralPath 'canvas-tool.mark') {
                                [Console]::WriteLine('{"id":"denied","method":"item/tool/call","params":{"threadId":"other-thread","turnId":"fixture-turn","callId":"wrong","tool":"canvas_files","arguments":{"action":"append","file":"findings.md","markdown":"outside thread"}}}')
                                $denied = ConvertFrom-Json -InputObject ([Console]::ReadLine())
                                if ($denied.id -ne 'denied' -or $denied.result.success -ne $false) { exit 13 }
                                [Console]::WriteLine('{"id":"allowed","method":"item/tool/call","params":{"threadId":"fixture-thread","turnId":"fixture-turn","callId":"write","tool":"canvas_files","arguments":{"action":"append","file":"findings.md","markdown":"fixture from active Codex"}}}')
                                $allowed = ConvertFrom-Json -InputObject ([Console]::ReadLine())
                                if ($allowed.id -ne 'allowed' -or $allowed.result.success -ne $true) { exit 14 }
                            }
                            if (-not (Test-Path -LiteralPath 'empty-answer.mark')) {
                                [Console]::WriteLine('{"method":"item/agentMessage/delta","params":{"delta":"fixture response"}}')
                            }
                            [Console]::WriteLine('{"method":"turn/completed","params":{"turn":{"status":"completed"}}}')
                        }
                    }
                }
                """;
            var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
            File.WriteAllText(launcher, $"@echo off\r\npowershell.exe -NoProfile -NonInteractive -EncodedCommand {encoded}\r\n");
        }
        else
        {
            File.WriteAllText(launcher, """
                #!/bin/sh
                while IFS= read -r line; do
                    id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
                    case "$line" in
                        *'"method":"initialize"'*) printf '{"id":%s,"result":{}}\n' "$id" ;;
                        *'"method":"thread/start"'*)
                            if [ -f canvas-tool.mark ]; then
                                case "$line" in *'"name":"canvas_files"'*) ;; *) exit 12 ;; esac
                            fi
                            printf '{"id":%s,"result":{"thread":{"id":"fixture-thread"}}}\n' "$id" ;;
                        *'"method":"turn/start"'*)
                            printf '{"id":%s,"result":{"turn":{"id":"fixture-turn"}}}\n' "$id"
                            : >"started-$$.mark"
                            while [ ! -f release.mark ]; do sleep 0.05; done
                            if [ -f canvas-tool.mark ]; then
                                printf '%s\n' '{"id":"denied","method":"item/tool/call","params":{"threadId":"other-thread","turnId":"fixture-turn","callId":"wrong","tool":"canvas_files","arguments":{"action":"append","file":"findings.md","markdown":"outside thread"}}}'
                                IFS= read -r denied
                                case "$denied" in *'"id":"denied"'*'"success":false'*) ;; *) exit 13 ;; esac
                                printf '%s\n' '{"id":"allowed","method":"item/tool/call","params":{"threadId":"fixture-thread","turnId":"fixture-turn","callId":"write","tool":"canvas_files","arguments":{"action":"append","file":"findings.md","markdown":"fixture from active Codex"}}}'
                                IFS= read -r allowed
                                case "$allowed" in *'"id":"allowed"'*'"success":true'*) ;; *) exit 14 ;; esac
                            fi
                            if [ ! -f empty-answer.mark ]; then
                                printf '%s\n' '{"method":"item/agentMessage/delta","params":{"delta":"fixture response"}}'
                            fi
                            printf '%s\n' '{"method":"turn/completed","params":{"turn":{"status":"completed"}}}'
                            ;;
                    esac
                done
                """);
            File.SetUnixFileMode(launcher, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        }
        return launcher;
    }

    private sealed class FixtureCodexPolicy(bool native = false) : ICodexModelPolicyService
    {
        public CodexResolvedModel ResolveModel(string? id, string? effort) => new(native
            ? new("fixture-native", "Fixture", "", "fixture", null, false, false)
            : new("profile:fixture", "Fixture", "", null, "fixture", false, false), null);
        public CodexModelPolicyDto GetPolicy() => throw new NotSupportedException();
        public CodexModelPolicyDto UpdatePolicy(AuthenticatedUser user, CodexModelPolicyUpdateRequest request) => throw new NotSupportedException();
    }

    private static async Task<string> GitAsync(string directory, CancellationToken token, params string[] args)
    {
        var info = new ProcessStartInfo("git") { WorkingDirectory = directory, UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
        foreach (var arg in args) info.ArgumentList.Add(arg);
        using var process = Process.Start(info)!;
        var output = process.StandardOutput.ReadToEndAsync(token);
        var error = process.StandardError.ReadToEndAsync(token);
        await process.WaitForExitAsync(token);
        Assert.True(process.ExitCode == 0, await error);
        return (await output).Trim();
    }

    private sealed class FixtureHost(string root) : IHostEnvironment
    {
        public string ContentRootPath { get; set; } = root;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
        public string EnvironmentName { get; set; } = "Test";
        public string ApplicationName { get; set; } = "CanvasFixture";
    }

    private static string WriteDeepSeekFixture(string directory)
    {
        var windows = OperatingSystem.IsWindows();
        var launcher = Path.Combine(directory, windows ? "dsh-fixture.cmd" : "dsh-fixture.sh");
        if (windows)
        {
            const string script = """
                while ($line = [Console]::ReadLine()) {
                    $message = $line | ConvertFrom-Json
                    [Console]::WriteLine((@{ jsonrpc = '2.0'; id = $message.id; result = @{} } | ConvertTo-Json -Compress))
                    if ($message.method -eq 'session/prompt') {
                        $session = $message.params.sessionId
                        $kind = if ($session -like 'aiagent-canvas-*') { 'canvas-session' } else { 'chat-session' }
                        if (-not (Test-Path -LiteralPath 'empty-answer.mark')) {
                            $chunk = @{ type = 'text-delta'; text = "fixture $env:DSH_PERMISSION_MODE $kind" }
                            $event = @{ type = 'assistant/chunk'; data = @{ chunk = $chunk } }
                            [Console]::WriteLine((@{ jsonrpc = '2.0'; method = 'session.event'; params = @{ sessionId = $session; event = $event } } | ConvertTo-Json -Depth 8 -Compress))
                        }
                        [Console]::WriteLine((@{ jsonrpc = '2.0'; method = 'session.status'; params = @{ sessionId = $session; status = 'idle' } } | ConvertTo-Json -Compress))
                    }
                }
                """;
            var encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
            File.WriteAllText(launcher, $"@echo off\r\nif \"%~1\"==\"--version\" exit /b 2\r\npowershell.exe -NoProfile -NonInteractive -EncodedCommand {encoded}\r\n");
        }
        else
        {
            File.WriteAllText(launcher, """
                #!/bin/sh
                if [ "$1" = '--version' ]; then exit 2; fi
                while IFS= read -r message; do
                  id=$(printf '%s' "$message" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
                  printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
                  case "$message" in
                    *'"method":"session/prompt"'*)
                      session=$(printf '%s' "$message" | sed -n 's/.*"sessionId":"\([a-zA-Z0-9-]*\)".*/\1/p')
                      case "$session" in aiagent-canvas-*) kind=canvas-session ;; *) kind=chat-session ;; esac
                      if [ ! -f empty-answer.mark ]; then
                        printf '{"jsonrpc":"2.0","method":"session.event","params":{"sessionId":"%s","event":{"type":"assistant/chunk","data":{"chunk":{"type":"text-delta","text":"fixture %s %s"}}}}}\n' "$session" "$DSH_PERMISSION_MODE" "$kind"
                      fi
                      printf '{"jsonrpc":"2.0","method":"session.status","params":{"sessionId":"%s","status":"idle"}}\n' "$session"
                      ;;
                  esac
                done
                """);
            File.SetUnixFileMode(launcher, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        }
        return launcher;
    }

    private WorkCanvasNodeDto AddNode(string id, string? targetCanvas = null, string agent = "codex")
    {
        db.Insertable(new AiChatSession { Id = id, UserId = owner.Id, Title = id, PreferencesJson = JsonSerializer.Serialize(new { agent }) }).ExecuteCommand();
        return canvas.AddNode(owner, targetCanvas ?? canvasId, new() { SessionId = id })!;
    }

    private long AddTaskProject(string name)
    {
        var projectId = db.Insertable(new AiCodeProject { Name = name, DisplayName = name, RootPath = "fixture" }).ExecuteReturnBigIdentity();
        db.Insertable(new AiUserCodeProject { UserId = owner.Id, CodeProjectId = projectId }).ExecuteCommand();
        return projectId;
    }

    private long InsertProjectTask(long project, string userId, string title) => db.Insertable(new AiProjectTask
    {
        UserId = userId, CodeProjectId = project, Title = title, Description = "Source task details",
    }).ExecuteReturnBigIdentity();

    private static CanvasCollaborationApproval ApproveTaskDraft(CanvasProjectTaskDraft draft) => new(Guid.NewGuid().ToString("N"), draft.Goal, "team",
        draft.Tasks.Select((task, index) => new CanvasTaskAssignment(task.NodeId, $"Edited assignment {index + 1}", index == 0 ? [] : [draft.Tasks[0].NodeId],
            ProjectTaskId: task.ProjectTaskId, TaskSnapshotSha256: task.TaskSnapshotSha256)).ToArray());

    private void Link(WorkCanvasNodeDto source, WorkCanvasNodeDto target) =>
        Assert.NotNull(canvas.AddWorkflowLink(owner, canvasId, new() { SourceNodeId = source.Id, TargetNodeId = target.Id }));

    private static CanvasCollaborationApproval ApproveRequest(params WorkCanvasNodeDto[] nodes) =>
        new(Guid.NewGuid().ToString("N"), "Inspect the project", "team", nodes.Select(node => new CanvasTaskAssignment(node.Id, "Review inputs.")).ToList());

    private static string WithAgentReport(string output, object report) => $"{output}\n```canvas-events\n{JsonSerializer.Serialize(report)}\n```";

    private CanvasCollaborationRun Current() => Assert.Single(collaboration.List(owner, canvasId));
    private CanvasCollaborationWorker Worker(CanvasDispatchCapacity? capacity = null) =>
        new(db, chat, null!, NullLogger<CanvasCollaborationWorker>.Instance, configuration, workspaces, materialService, capacity: capacity);

    private static async Task AdvanceUntil(CanvasCollaborationWorker worker, Func<bool> condition)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        while (!condition())
        {
            await worker.PollAsync(timeout.Token);
            await Task.Delay(15, timeout.Token);
        }
    }

    private static async Task WaitForAsync(Func<bool> condition, CancellationToken token)
    {
        while (!condition()) await Task.Delay(15, token);
    }

    public void Dispose()
    {
        db.Dispose();
        File.Delete(path);
    }

    private sealed class FixtureChat(ISqlSugarClient db) : IChatDispatcher
    {
        public sealed record Job(AuthenticatedUser User, ChatCompleteRequest Request, TaskCompletionSource Finished, AgentStreamEventHandler Send);
        public ConcurrentDictionary<string, Job> Pending { get; } = new();
        public ConcurrentQueue<(string SessionId, string CommandId)> Cancellations { get; } = new();
        public ConcurrentQueue<string> RestoredCommands { get; } = new();
        public bool DeferCancellation { get; set; }
        public Task<bool>? DeferredCancellationSignal { get; set; }
        public List<ChatCompleteRequest> NativeFollowups { get; } = [];
        public IDshChatService? DeepSeek { get; set; }
        public CanvasCollaborationWorkspaces? WritableWorkspace { get; set; }
        public CodexChatService? WritableCodex { get; set; }

        public Task<ChatCompleteResponse> CompleteAsync(ChatCompleteRequest request, Func<CancellationToken, Task<AuthenticatedUser>> authenticate,
            CancellationToken token) => throw new NotSupportedException();

        public async Task DispatchStreamAsync(AuthenticatedUser user, ChatCompleteRequest request, ChatDebugTrace? trace, AgentStreamEventHandler send,
            Func<CancellationToken, Task<AuthenticatedUser>> refreshUser, CancellationToken token)
        {
            Assert.Equal("canvas-collaboration", request.ClientRuntimeId);
            if (request.ResumeQueued)
            {
                Assert.True(request.CanvasQueuedRecovery);
                request = new ChatDeliveryService(db, null!).Restore(user, request);
                RestoredCommands.Enqueue(request.CommandId!);
                request.ResumeQueued = false;
            }
            request.RuntimeUserId = user.Id;
            if (request.CanvasSteerTargetCommandId != null)
            {
                Assert.Equal(Pending[request.SessionId!].Request.CommandId, request.CanvasSteerTargetCommandId);
                Assert.Equal("steer", request.DeliveryIntent);
                NativeFollowups.Add(request);
                using var connection = db.CopyNew();
                connection.Insertable(new AiChatDelivery
                {
                    Id = ChatCommandStore.Key(user.Id, request.CommandId!), UserId = user.Id,
                    SessionId = request.SessionId!, CommandId = request.CommandId!, Status = "steered"
                }).ExecuteCommand();
                await send(new() { Type = "delivery_accepted" }, token);
                return;
            }
            if (request.CodexSandboxMode == "workspace-write")
            {
                var replayed = JsonSerializer.Deserialize<ChatCompleteRequest>(JsonSerializer.Serialize(request))!;
                replayed.RuntimeUserId = user.Id;
                var workspace = WritableWorkspace!.ResolveForExecution(replayed)!;
                Assert.False(File.Exists(Path.Combine(workspace, "untracked.txt")));
                var file = Path.Combine(workspace, "source.txt");
                Assert.Equal("committed source", File.ReadAllText(file).Trim());
                Assert.Empty(await GitAsync(workspace, token, "remote"));
                replayed.Message += " changed";
                Assert.Throws<UnauthorizedAccessException>(() => WritableWorkspace.ResolveForExecution(replayed));
                using var command = new ChatCommandStore(db).Begin(request, user)!;
                var result = await WritableCodex!.CompleteAsync(request, send, token);
                var saved = SaveReply(request.SessionId!, result.Content);
                command.Append(new() { Type = "completed", Metadata = { ["assistant_message_id"] = saved } });
                return;
            }
            if (request.Agent == DshChatService.AgentId)
            {
                Assert.Equal("queue", request.DeliveryIntent);
                using var command = new ChatCommandStore(db).Begin(request, user)!;
                await send(new() { Type = "delivery_accepted" }, token);
                await send(new() { Type = "delivery_started" }, token);
                var reply = await DeepSeek!.CompleteAsync(request, send, token);
                var saved = SaveReply(request.SessionId!, reply.Content);
                command.Append(new() { Type = "completed", Metadata = { ["assistant_message_id"] = saved } });
                return;
            }
            if (request.Agent == "codex") Assert.Equal("read-only", request.CodexSandboxMode);
            var job = new Job(user, request, new(TaskCreationOptions.RunContinuationsAsynchronously), send);
            Assert.True(Pending.TryAdd(request.SessionId!, job));
            await job.Finished.Task.WaitAsync(token);
        }

        public Task NotifyAsync(string session, string eventType) => Pending[session].Send(new() { Type = eventType }, default);

        public long SaveReply(string session, string answer)
        {
            using var connection = db.CopyNew();
            return connection.Insertable(new AiChatMessage { SessionId = session, Role = "assistant", Content = answer }).ExecuteReturnBigIdentity();
        }

        public void Complete(string session, string answer, ChatCommandStore.Lease? journal = null)
        {
            Assert.True(Pending.TryRemove(session, out var job));
            var saved = SaveReply(session, answer);
            using var lease = journal == null ? new ChatCommandStore(db).Begin(job.Request, job.User) : null;
            (journal ?? lease)!.Append(new() { Type = "completed", Metadata = { ["assistant_message_id"] = saved } });
            job.Finished.SetResult();
        }

        public void Fail(string session, string userId)
        {
            Assert.True(Pending.TryRemove(session, out var job));
            using var connection = db.CopyNew();
            connection.Insertable(new AiChatDelivery { Id = ChatCommandStore.Key(userId, job.Request.CommandId!), UserId = userId,
                SessionId = session, CommandId = job.Request.CommandId!, Status = "failed" }).ExecuteCommand();
            job.Finished.SetResult();
        }

        public Task<bool> CancelAsync(AuthenticatedUser user, string sessionId, string commandId, CancellationToken token)
        {
            if (DeferCancellation && Pending.TryGetValue(sessionId, out var running))
            {
                Assert.Equal(commandId, running.Request.CommandId);
                Cancellations.Enqueue((sessionId, commandId));
                return DeferredCancellationSignal?.WaitAsync(token) ?? Task.FromResult(true);
            }
            if (!Pending.TryRemove(sessionId, out var job)) return Task.FromResult(false);
            Assert.Equal(commandId, job.Request.CommandId);
            Cancellations.Enqueue((sessionId, commandId));
            using var lease = new ChatCommandStore(db).Begin(job.Request, user)!;
            lease.Append(new() { Type = "cancelled" });
            job.Finished.SetResult();
            return Task.FromResult(true);
        }
    }
}
