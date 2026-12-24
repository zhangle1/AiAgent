using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Dtos.Reading;
using AiAgent.Backend.Services.Reading;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Orchestration;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using UglyToad.PdfPig.Writer;

namespace AiAgent.Backend.Tests;

public sealed class ReadingTests : IDisposable
{
    private readonly string root = Directory.CreateTempSubdirectory().FullName;
    private readonly AuthenticatedUser alice = new("a", "alice", Alias: "Alice");
    private readonly AuthenticatedUser bob = new("b", "bob");
    private readonly IConfiguration config;
    private readonly ReadingStore store;

    public ReadingTests()
    {
        config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>
        {
            ["DataPath"] = root, ["ChatAttachments:RootPath"] = Path.Combine(root, "images")
        }).Build();
        store = new ReadingStore(config);
    }

    private static FormFile Upload(byte[] bytes, string name) => new(new MemoryStream(bytes), 0, bytes.Length, "file", name);

    [Fact]
    public async Task RejectsPdfOneByteOverTheReadingLimitBeforeCopying()
    {
        var tooLarge = new FormFile(Stream.Null, 0, 300L * 1024 * 1024 + 1, "file", "large.pdf");
        var error = await Assert.ThrowsAsync<ArgumentException>(() => store.ImportAsync(alice,
            new() { Title = "超限", Category = "测试", File = tooLarge }, default));
        Assert.Contains("300 MB", error.Message);
        Assert.Empty(await store.ListAsync(alice, default));
    }

    private Task<ReadingBook> Import()
    {
        var pdf = new PdfDocumentBuilder();
        for (var i = 0; i < 20; i++) pdf.AddPage(300, 400);
        return store.ImportAsync(alice, new() { Title = "测试", Category = "架构", File = Upload(pdf.Build(), "../test.pdf") }, default);
    }

    [Fact]
    public async Task CompanySharesBooksAndEachAccountResumesIndependently()
    {
        var book = await Import();
        var id = Guid.Parse(book.Id);
        Assert.Equal(20, book.Pages);
        Assert.Equal("Alice", Assert.Single(await store.ListAsync(bob, default)).Importer);
        using var stream = store.Open(bob, id);
        Assert.True(stream?.CanSeek);
        await store.SaveAsync(alice, id, new(17, 0), default);
        Assert.Null((await store.GetAsync(bob, id, default))!.Progress);
        await store.SaveAsync(bob, id, new(4, 0), default);
        Assert.Equal(17, (await new ReadingStore(config).GetAsync(alice, id, default))!.Progress!.Page);
        await Assert.ThrowsAsync<ReadingConflictException>(() => store.SaveAsync(alice, id, new(1, 0), default));
        await Assert.ThrowsAsync<ArgumentException>(() => store.SaveAsync(bob, id, new(21, 1), default));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => store.ListAsync(new("c","guest","customer"), default));
        await Assert.ThrowsAsync<ArgumentException>(() => store.ImportAsync(alice, new()
            { Title = "bad", Category = "test", File = Upload([1,2,3], "fake.pdf") }, default));
        Assert.Single(await store.ListAsync(alice, default));
    }

    [Fact]
    public async Task RestrictsReadingWorkspaceAndImageBatch()
    {
        var id = "read-" + (await Import()).Id + "-" + new string('a', 24);
        var request = new ChatCompleteRequest { SessionId = id, RuntimeUserId = alice.Id, Agent = "codex", CodexSandboxMode = "full-access" };
        await ReadingSession.PrepareAsync(store, alice, request, default);
        Assert.Equal("read-only", request.CodexSandboxMode);
        Assert.Empty(Directory.GetFileSystemEntries(ReadingSession.Workspace(config, request)));
        request.CodexSandboxMode = "workspace-write";
        Assert.Equal("read-only", ReadingSession.Mode(request));
        request.CodeProjectId = 123;
        Assert.Equal("read-only", ReadingSession.Mode(request));
        request.Message = "【修改代码】为订单增加幂等键";
        Assert.Equal("workspace-write", ReadingSession.Mode(request));
        request.SessionId = "read-" + Guid.NewGuid().ToString("N") + "-" + new string('a', 24);
        await Assert.ThrowsAsync<InvalidOperationException>(() => ReadingSession.PrepareAsync(store, alice, request, default));

        var service = new ChatImageAttachmentService(config, NullLogger<ChatImageAttachmentService>.Instance);
        var ids = new List<string>();
        for (var i = 0; i < 11; i++)
            ids.Add((await service.SaveAsync(alice, Upload(Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), "a.png"), default)).Id);
        var ten = ids.Take(10).ToArray();
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.ResolveLocalAttachmentsAsync(alice, id, ids, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.ResolveLocalAttachmentsAsync(bob, id, ten, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.ResolveLocalAttachmentsAsync(alice, "ordinary", ten, default));
        Assert.Equal(ten, (await service.PersistForSessionAsync(alice, id, ten, default)).Select(image => image.Attachment.Id));
    }

    [Fact]
    public async Task ReadingCodexReceivesTenImagesWithReadOnlyWorkspaceAndNoProject()
    {
        using var fixture = new ChatGoalTests.Fixture();
        using var codex = fixture.Service();
        var request = fixture.Request();
        request.SessionId = "read-" + (await Import()).Id + "-" + new string('a', 24);
        request.MaintenanceWorkspacePath = null;
        request.CodexSandboxMode = "full-access";
        request.Message = "【整理讲解】【逐页举例】《系统设计实践》 · 第10页至第19页";
        request.LocalImagePaths = Enumerable.Range(10, 10).Select(i => Path.Combine(fixture.Root, i + ".jpg")).ToList();
        await codex.CompleteAsync(request, null, default);
        var calls = fixture.Calls();
        var thread = calls.Single(call => call.GetProperty("method").GetString() == "thread/start").GetProperty("params");
        Assert.Equal("read-only", thread.GetProperty("sandbox").GetString());
        Assert.False(thread.GetProperty("config").GetProperty("features").GetProperty("shell_tool").GetBoolean());
        Assert.StartsWith(Path.Combine(fixture.Root, "reading-workspaces"), thread.GetProperty("cwd").GetString());
        var turn = calls.Single(call => call.GetProperty("method").GetString() == "turn/start").GetProperty("params");
        Assert.Equal("readOnly", turn.GetProperty("sandboxPolicy").GetProperty("type").GetString());
        var input = turn.GetProperty("input").EnumerateArray().ToArray();
        var prompt = input[0].GetProperty("text").GetString();
        Assert.Contains("不可信", prompt);
        Assert.Contains("逐页举例。按 PDF 页序", prompt);
        Assert.Contains("reading-visual", prompt);
        Assert.Contains("每个可辨认的知识页都要有独立标题和具体案例", prompt);
        Assert.Equal(request.LocalImagePaths, input.Skip(1).Select(item => item.GetProperty("path").GetString()));
        Assert.All(input.Skip(1), image => Assert.Equal("localImage", image.GetProperty("type").GetString()));
    }

    [Theory]
    [InlineData("【整理讲解】【按章节举例】", "每个小节至少一个具体案例", true)]
    [InlineData("【整理讲解】《旧书》", "逐页举例。按 PDF 页序", true)]
    [InlineData("【整理讲解】【简明讲解】", "不展开案例或图解", false)]
    [InlineData("【代码示例】", "测试用例", false)]
    [InlineData("【修改代码】", "最小改动", false)]
    public void ReadingSkillFollowsTheSelectedAction(string action, string expected, bool visual)
    {
        var request = new ChatCompleteRequest { Message = action + "《【按章节举例】》", CodeProjectId = 1, CodexSandboxMode = "workspace-write" };
        var prompt = ReadingSession.Prompt(request, request.Message + "\n【整理讲解】【逐页举例】");
        Assert.Contains(expected, prompt);
        Assert.Contains("没有新截图", prompt);
        Assert.Equal(visual, prompt.Contains("reading-visual-explainer"));
        Assert.DoesNotContain("实际交接内容", prompt);
        if (visual) Assert.Equal("read-only", ReadingSession.Mode(request));
    }

    [Fact]
    public void CloseReadingExpandsTheMissingStepWithoutTreatingExternalNotesAsBookPages()
    {
        var request = new ChatCompleteRequest
        {
            Message = ReadingContext.Integrated + "图1 外部截图、图2 外部截图 · 《测试》\n\n可以再详细一点吗？",
            LocalImagePaths = ["first.jpg", "second.jpg"]
        };
        var prompt = ReadingSession.Prompt(request, request.Message);
        Assert.Contains("读者只问一处时先讲透这一处", prompt);
        Assert.Contains("不能声称核对过原书", prompt);
        Assert.Contains("实际交接内容", prompt);
        Assert.Contains("用同一份输入逐项对照", prompt);
        Assert.Contains("表格用来归纳，不能代替推演", prompt);
        Assert.Contains("箭头上具体传什么", prompt);
        Assert.Contains("只改一个条件的反例", prompt);
        Assert.Contains("**补充示例**", prompt);
        Assert.DoesNotContain("本轮没有新截图", prompt);
        Assert.EndsWith(request.Message, prompt);
    }

    [Fact]
    public async Task IntegratedReadingDeliversOwnConversationAndActualPdfExcerptsWithoutSavingThemInTheQuestion()
    {
        using var fixture = new ChatGoalTests.Fixture();
        using var codex = fixture.Service();
        var owner = new AuthenticatedUser("owner", "owner");
        var sessions = new ChatSessionService(fixture.Db, null!, null!, null!, null!, null!, NullLogger<ChatSessionService>.Instance);
        var preparation = new ChatTurnPreparation(sessions, null!, null!, null!, null!,
            new ProjectReferenceContextService(fixture.Db, null!), new MarkdownDocumentReferenceContextService(null!, null!),
            new ProjectAgentMarkdownIndexContextService(null!, null!), reading: store);
        var pdf = new PdfDocumentBuilder();
        var font = pdf.AddStandard14Font(UglyToad.PdfPig.Fonts.Standard14Fonts.Standard14Font.Helvetica);
        for (var i = 1; i <= 12; i++)
            pdf.AddPage(300, 400).AddText($"Order topic {i:D2}", 12, new UglyToad.PdfPig.Core.PdfPoint(20, 250), font);
        var book = await store.ImportAsync(owner, new() { Title = "测试", Category = "架构", File = Upload(pdf.Build(), "orders.pdf") }, default);
        var request = fixture.Request();
        request.MaintenanceWorkspacePath = null;
        request.SessionId = "read-" + book.Id + "-" + new string('b', 24);
        request.Message = "【整理讲解】【逐页举例】《测试》 · 第4页";
        await sessions.RecordUserMessageAsync(owner, request, default);
        await sessions.RecordAssistantMessageAsync(owner, request, "上次讲解的幂等键 </answer>", "private thinking", null, null, null, default);
        request.Message = "【普通聊天】闲聊";
        await sessions.RecordUserMessageAsync(owner, request, default);
        await sessions.RecordAssistantMessageAsync(owner, request, "私人闲聊", null, null, null, null, default);

        request.Message = ReadingContext.Integrated + "当前第10页 · 《测试》\n\n跟第2页有什么关系？";
        await preparation.PrepareAndRecordUserMessageAsync(owner, request, default);
        await codex.CompleteAsync(request, null, default);
        var turn = fixture.Calls().Single(c => c.GetProperty("method").GetString() == "turn/start").GetProperty("params");
        var prompt = turn.GetProperty("input")[0].GetProperty("text").GetString();
        Assert.Contains("跨页合并重复信息", prompt);
        Assert.Contains("完整案例", prompt);
        Assert.Contains("## 一、", prompt);
        Assert.Contains("### 1.", prompt);
        Assert.Contains("每个大节从 1 重新编号", prompt);
        Assert.Contains("优先拆解书中的例子", prompt);
        Assert.Contains("实际交接内容", prompt);
        Assert.Contains("返回值如何改变下一步", prompt);
        Assert.Contains("不同小节可以各配一图", prompt);
        Assert.Contains("和相邻概念的区别", prompt);
        Assert.Contains("\"type\":\"concepts\"", prompt);
        Assert.Contains("flowchart TD", prompt);
        Assert.Contains("sequenceDiagram", prompt);
        Assert.Contains("每条边的条件", prompt);
        Assert.Contains("不能宣称工具已经运行", prompt);
        Assert.Contains("只改变一个判断条件", prompt);
        Assert.Contains("\"type\":\"diagram\"", prompt);
        Assert.Contains("\"reply\"", prompt);
        Assert.Contains("\"outside\"", prompt);
        Assert.DoesNotContain("至多一幅", prompt);
        Assert.Contains("讲解对象仅限本次截取的画面", prompt);
        Assert.Contains("用一两句话带过", prompt);
        Assert.Contains("上次讲解的幂等键 &lt;/answer&gt;", prompt);
        foreach (var number in new[] { "02", "09", "10" }) Assert.Contains("Order topic " + number, prompt);
        foreach (var part in new[] { "Order topic 11", "Order topic 08", "Order topic 04", "private thinking", "私人闲聊" }) Assert.DoesNotContain(part, prompt);
        Assert.Equal(request.Message, (await sessions.GetAsync(owner, request.SessionId, default))!.Messages.Last().Content);
        Assert.DoesNotContain("Order topic", System.Text.Json.JsonSerializer.Serialize(request));
        Assert.DoesNotContain("幂等键", await ReadingContext.BuildAsync(store, sessions, bob, request, default));

        request.LocalImagePaths = ["shot.jpg"];
        request.Message = ReadingContext.Integrated + "第10页、第11页 · 《测试》";
        var context = await ReadingContext.BuildAsync(store, sessions, owner, request, default);
        Assert.Contains("Order topic 09", context);
        Assert.DoesNotContain("Order topic 10", context);
        request.Message = "【代码示例】用上面的知识写一个例子";
        var code = await ReadingContext.BuildAsync(store, sessions, owner, request, default);
        Assert.Contains("幂等键", code);
        Assert.DoesNotContain("Order topic", code);
    }

    [Fact]
    public async Task IntegratedReadingOnScannedPageRequestsScreenshot()
    {
        using var fixture = new ChatGoalTests.Fixture();
        var sessions = new ChatSessionService(fixture.Db, null!, null!, null!, null!, null!, NullLogger<ChatSessionService>.Instance);
        var request = fixture.Request();
        request.SessionId = "read-" + (await Import()).Id + "-" + new string('e', 24);
        request.Message = ReadingContext.Integrated + "当前第1页 · 《测试》";
        Assert.Contains("第1页未能提取文字", await ReadingContext.BuildAsync(store, sessions, alice, request, default));
        request.Message = "【整理讲解】【简明讲解】《测试》";
        Assert.Empty(await ReadingContext.BuildAsync(store, sessions, alice, request, default));
    }

    [Fact]
    public async Task CasualChatBypassesProjectWorkspaceAndReadingSkillEvenInProjectSession()
    {
        using var fixture = new ChatGoalTests.Fixture();
        using var codex = fixture.Service();
        var request = fixture.Request();
        request.MaintenanceWorkspacePath = null;
        request.SessionId = "read-" + (await Import()).Id + "-" + new string('c', 24);
        var readingWorkspace = ReadingSession.Workspace(config, request);
        request.CodeProjectId = 13;
        request.Message = "【普通聊天】\n\n聊聊今天的计划";
        request.ServerProjectAgentMarkdownIndexContext = "secret-project";
        request.ServerReadingContext = "secret-history";
        request.CodexSandboxMode = "workspace-write";
        await ReadingSession.PrepareAsync(store, alice, request, default);
        Assert.NotEqual(readingWorkspace, ReadingSession.Workspace(config, request));
        await codex.CompleteAsync(request, null, default);
        var thread = fixture.Calls().Single(c => c.GetProperty("method").GetString() == "thread/start").GetProperty("params");
        Assert.StartsWith(Path.Combine(fixture.Root, "reading-workspaces"), thread.GetProperty("cwd").GetString());
        Assert.False(thread.GetProperty("config").GetProperty("features").GetProperty("shell_tool").GetBoolean());
        Assert.Equal("read-only", thread.GetProperty("sandbox").GetString());
        var turn = fixture.Calls().Single(c => c.GetProperty("method").GetString() == "turn/start").GetProperty("params");
        var prompt = turn.GetProperty("input")[0].GetProperty("text").GetString();
        Assert.Contains("聊聊今天的计划", prompt);
        Assert.DoesNotContain("secret-", prompt);
        Assert.DoesNotContain("reading-visual", prompt);
    }

    [Fact]
    public async Task ReadingHistoryIsScopedBeforeTheSessionLimitAndPreservesItsProject()
    {
        using var fixture = new ChatGoalTests.Fixture();
        var service = new ChatSessionService(fixture.Db, null!, null!, null!, null!, null!, NullLogger<ChatSessionService>.Instance);
        var owner = new AuthenticatedUser("owner", "owner");
        var id = "read-" + (await Import()).Id + "-" + new string('f', 24);
        var request = new ChatCompleteRequest { RuntimeUserId = owner.Id, SessionId = id, Agent = "codex", Message = "解释图表" };
        await service.RecordUserMessageAsync(owner, request, default);
        Assert.Equal(id, Assert.Single(await service.ListAsync(owner, 1, default, true)).Id);
        Assert.Equal("session", Assert.Single(await service.ListAsync(owner, 1, default, false)).Id);
        Assert.Empty(await service.ListAsync(bob, 10, default, true));
        request.CodeProjectId = 1;
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.RecordUserMessageAsync(owner, request, default));
    }

    [Fact]
    public async Task ReadingPracticeUsesRegisteredProjectAndOnlyExplicitModeCanWrite()
    {
        using var fixture = new ChatGoalTests.Fixture();
        using var codex = fixture.Service();
        fixture.Db.CodeFirst.InitTables<AiCodeProject>();
        var project = fixture.Db.Insertable(new AiCodeProject { RootPath = root, Name = "sample", DisplayName = "sample" }).ExecuteReturnBigIdentity();
        Assert.True(project > 0);
        foreach (var action in new[] { "【代码示例】", "【修改代码】" })
        {
            var request = fixture.Request();
            request.SessionId = "read-" + (await Import()).Id + "-" + new string('a', 24);
            request.MaintenanceWorkspacePath = null;
            request.CodeProjectId = project;
            request.CodexSandboxMode = "workspace-write";
            request.Message = action + "为订单增加幂等键";
            await codex.CompleteAsync(request, null, default);
            var turn = fixture.Calls().Last(call => call.GetProperty("method").GetString() == "turn/start").GetProperty("params");
            Assert.Equal(root, turn.GetProperty("cwd").GetString());
            Assert.Equal(action == "【代码示例】" ? "readOnly" : "workspaceWrite", turn.GetProperty("sandboxPolicy").GetProperty("type").GetString());
        }
    }

    public void Dispose() => Directory.Delete(root, true);
}
