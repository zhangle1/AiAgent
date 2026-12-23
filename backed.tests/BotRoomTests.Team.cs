using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Dtos.Chat;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Bots;
using AiAgent.Backend.Services.Chat;
using AiAgent.Backend.Services.Chat.Agentic;
using AiAgent.Backend.Services.Parsing;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using System.IO;
using System.Text;

namespace AiAgent.Backend.Tests;

public sealed partial class BotRoomTests
{
    private readonly AuthenticatedUser guest = new("guest", "同事", "user");

    private sealed class PresenceClock : TimeProvider
    {
        private long seconds;
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.UnixEpoch.AddSeconds(Interlocked.Read(ref seconds));
        public void Advance(int amount) => Interlocked.Add(ref seconds, amount);
    }

    [Fact]
    public void Presence_tracks_the_workspace_without_opening_chat_and_expires_without_a_stream()
    {
        AddContact();
        var clock = new PresenceClock();
        var events = new TeamEvents(clock);
        var service = new BotService(db, new ProjectAccessService(db), provider, provider, NullLogger<BotService>.Instance,
            new CodexModelPolicyService(db), provider, provider, events: events);
        using var observer = service.Subscribe(user);
        using var stranger = events.Subscribe("stranger", [999]);
        Assert.True(observer.Reader.TryRead(out var connected));
        Assert.Equal("activity", connected.Kind);
        BotContact Contact() => Assert.Single(service.DirectoryFor(user, false).Contacts);
        void Changed()
        {
            Assert.True(observer.Reader.TryRead(out var notice));
            Assert.Equal("activity", notice.Kind);
            Assert.False(observer.Reader.TryPeek(out _));
            Assert.True(stranger.Reader.TryRead(out var shared));
            Assert.Equal(new TeamEvents.Notice("activity"), shared);
        }
        _ = service.DirectoryFor(guest);
        Assert.False(Contact().Online);
        service.Heartbeat(guest);
        Changed();
        for (var elapsed = 30; elapsed < 300; elapsed += 30)
        {
            clock.Advance(30);
            service.Heartbeat(guest, elapsed);
            Assert.True(Contact().Online);
            Assert.False(Contact().Idle);
            Assert.False(observer.Reader.TryPeek(out _));
        }
        // Keep both observers active so that only the member under test goes idle.
        service.Heartbeat(user);
        events.Heartbeat("stranger", 0, null);
        clock.Advance(30);
        service.CheckPresence();
        Changed();
        Assert.True(Contact().Online && Contact().Idle);
        service.Heartbeat(guest, 300);
        _ = service.DirectoryFor(guest);
        Assert.True(Contact().Idle);
        Assert.False(observer.Reader.TryPeek(out _));
        service.Heartbeat(guest, 0);
        Changed();
        service.Heartbeat(guest, 600);
        Assert.False(Contact().Idle);
        clock.Advance(119);
        Assert.True(Contact().Online);
        clock.Advance(1);
        service.CheckPresence();
        Changed();
        Assert.False(Contact().Online || Contact().Idle);
    }

    [Fact]
    public void Idle_tabs_keep_presence_while_connected_and_reconnecting_does_not_wake_the_user()
    {
        var clock = new PresenceClock();
        var events = new TeamEvents(clock);
        using var first = events.Subscribe("u", [1]);
        events.Heartbeat("u", 0, "chat");
        clock.Advance(301);
        events.CheckPresence();
        Assert.Equal(TeamEvents.State.Idle, events.PresenceSnapshot()["u"]);
        events.Heartbeat("u", 301, "chat");
        first.Dispose();
        using var second = events.Subscribe("u", [1]);
        Assert.Equal(TeamEvents.State.Idle, events.PresenceSnapshot()["u"]);
        events.Heartbeat("u", 0, "chat");
        events.Heartbeat("u", 302, "chat");
        Assert.Equal(TeamEvents.State.Active, events.PresenceSnapshot()["u"]);
        second.Dispose();
        clock.Advance(120);
        events.CheckPresence();
        Assert.Empty(events.PresenceSnapshot());
    }

    private void AddContact()
    {
        db.Insertable(new AiUser { Id = guest.Id, Username = guest.Username, Role = guest.Role }).ExecuteCommand();
        db.Insertable(new AiUserCodeProject { UserId = guest.Id, CodeProjectId = 1 }).ExecuteCommand();
    }

    [Fact]
    public void Staff_see_each_others_activity_and_chat_without_a_common_project()
    {
        AddContact();
        db.Deleteable<AiUserCodeProject>().Where(x => x.UserId == guest.Id).ExecuteCommand();
        using var member = bots.Subscribe(guest);
        using var admin = bots.Subscribe(user);
        bots.Heartbeat(user, 0, "knowledge");
        bots.Heartbeat(guest, 0, "settings");
        var colleague = Assert.Single(bots.DirectoryFor(user).Contacts);
        Assert.True(colleague.Online);
        Assert.False(colleague.Admin);
        Assert.Equal("设置", colleague.Activity);
        Assert.Empty(colleague.Projects);
        var owner = Assert.Single(bots.DirectoryFor(guest).Contacts);
        Assert.True(owner.Admin);
        Assert.Equal("知识库", owner.Activity);
        Assert.Empty(owner.Projects);
        Assert.Throws<BotError>(() => bots.Direct(user, new(1, guest.Id)));
        var dm = bots.Direct(guest, new(0, user.Id));
        Assert.Equal(0, dm.ProjectId);
        Assert.Equal(dm.Id, bots.Direct(user, new(0, guest.Id)).Id);
        bots.Send(user, dm.Id, new(Key(), "不需要项目"));
        Assert.Equal("不需要项目", Assert.Single(bots.Detail(guest, dm.Id).Messages).Body);
        Assert.Equal(dm.Id, Assert.Single(bots.Inbox(guest)).Id);
        Assert.Equal(dm.Id, Assert.Single(bots.DirectoryFor(guest).Rooms).Id);
        Assert.Throws<BotError>(() => bots.Detail(other, dm.Id));
        Assert.Throws<BotError>(() => bots.Direct(user, new(0, user.Id)));
        Assert.Null(bots.Claim());
        while (member.Reader.TryRead(out _)) { }
        bots.Heartbeat(user, 0, "team");
        Assert.True(member.Reader.TryRead(out var changed));
        Assert.Equal(new TeamEvents.Notice("activity"), changed);
        bots.Heartbeat(user, 45, "chat");
        Assert.Equal("团队聊天", Assert.Single(bots.DirectoryFor(guest).Contacts).Activity);
        bots.Heartbeat(user, 0, "private URL");
        Assert.Null(Assert.Single(bots.DirectoryFor(guest).Contacts).Activity);
    }

    [Fact]
    public void Directory_counts_only_live_sessions_in_common_projects()
    {
        AddContact();
        var store = new ChatCommandStore(db);
        IDisposable Start(long project)
        {
            var session = new AiChatSession { UserId = user.Id, CodeProjectId = project };
            db.Insertable(session).ExecuteCommand();
            return store.Begin(new ChatCompleteRequest { CommandId = Key(), RuntimeUserId = user.Id,
                CodeProjectId = project, SessionId = session.Id, Message = "private" }, user)!;
        }
        using var hidden = Start(2);
        using (Start(1))
        {
            var contact = Assert.Single(bots.DirectoryFor(guest).Contacts);
            Assert.Equal("德民", Assert.Single(contact.ActiveProjects));
            Assert.True(contact.OtherWork);
            Assert.Equal(1, contact.Sessions);
        }
        Assert.Equal(0, Assert.Single(bots.DirectoryFor(guest).Contacts).Sessions);
    }

    [Fact]
    public async Task Delivery_and_command_report_one_running_session_and_both_publish_changes()
    {
        AddContact();
        var events = new TeamEvents();
        var service = new BotService(db, new ProjectAccessService(db), provider, provider, NullLogger<BotService>.Instance,
            new CodexModelPolicyService(db), provider, provider, events: events);
        var delivery = new ChatDeliveryService(db, null!, teamEvents: events);
        var commands = new ChatCommandStore(db, events);
        var session = new AiChatSession { UserId = user.Id, CodeProjectId = 1 };
        db.Insertable(session).ExecuteCommand();
        using var watcher = service.Subscribe(guest);
        var request = new ChatCompleteRequest { SessionId = session.Id, RuntimeUserId = user.Id, CommandId = Key(),
            Agent = "codex", DeliveryIntent = "queue", Message = "not public" };
        var admission = await delivery.EnterAsync(user, request, (_, _) => Task.CompletedTask, default);
        Assert.NotNull(admission);
        admission.Registered();
        Assert.True(watcher.Reader.TryRead(out var started));
        Assert.Equal("activity", started.Kind);
        int Count() => Assert.Single(service.DirectoryFor(guest, false).Contacts).Sessions;
        Assert.Equal(1, Count());
        using (commands.Begin(request, user)) Assert.Equal(1, Count());
        Assert.Equal(1, Count());
        while (watcher.Reader.TryRead(out _)) { }
        admission.Succeeded = true;
        await admission.DisposeAsync();
        Assert.True(watcher.Reader.TryRead(out var stopped));
        Assert.Equal("activity", stopped.Kind);
        Assert.Equal(0, Count());
    }

    [Fact]
    public void Inbox_follows_membership_and_only_marks_the_seen_version_as_read()
    {
        AddContact();
        var bot = Create("Alpha");
        var room = bots.Create(user, new(Key(), 1, "群聊", "group", null, null, [bot], People: [guest.Id]));
        using var subscriber = bots.Subscribe(guest);
        using var otherTab = bots.Subscribe(guest);
        using var stranger = bots.Subscribe(other);
        while (subscriber.Reader.TryRead(out _)) { }
        bots.Send(user, room.Id, new(Key(), "第一条"));
        Assert.True(subscriber.Reader.TryRead(out var notice));
        Assert.Equal("room", notice.Kind);
        Assert.Equal(room.Id, notice.Room);
        Assert.False(stranger.Reader.TryRead(out _));
        var first = Assert.Single(bots.Inbox(guest));
        Assert.True(first.Unread);
        Assert.False(Assert.Single(bots.Inbox(user)).Unread);
        bots.Send(user, room.Id, new(Key(), "第二条"));
        Assert.False(bots.MarkRead(guest, room.Id, new(first.Version)));
        var next = Assert.Single(bots.Inbox(guest));
        Assert.True(next.Unread);
        Assert.Equal("第二条", next.Preview);
        Assert.True(next.Version > first.Version);
        while (otherTab.Reader.TryRead(out _)) { }
        Assert.True(bots.MarkRead(guest, room.Id, new(next.Version)));
        Assert.True(otherTab.Reader.TryRead(out var read));
        Assert.Equal("read", read.Kind);
        Assert.False(Assert.Single(bots.Inbox(guest)).Unread);
        bots.UpdateGroup(user, room.Id, new(1, [bot], "none", []));
        Assert.Null(bots.EventRoom(guest, room.Id));
        Assert.Throws<BotError>(() => bots.MarkRead(guest, room.Id, new(next.Version)));
        bots.UpdateGroup(user, room.Id, new(2, [bot], "none", [guest.Id]));
        var rejoined = Assert.Single(bots.Inbox(guest));
        Assert.Empty(rejoined.Preview);
        Assert.False(rejoined.Unread);
    }

    private sealed class TestOcr : IImageOcrService
    {
        public Task<List<ChatImageOcrResult>> ExtractAsync(IEnumerable<string> paths, AgentStreamEventHandler? onEvent, CancellationToken ct)
        {
            Assert.True(File.Exists(Assert.Single(paths)));
            return Task.FromResult(new List<ChatImageOcrResult> { new() { Text = "OCR_SAMPLE" } });
        }
        public Task<ImageOcrDiagnosticDto> DiagnoseAsync(string? imagePath, CancellationToken ct) => throw new NotSupportedException();
    }

    [Fact]
    public async Task Media_is_sender_scoped_and_only_visible_during_current_membership()
    {
        AddContact();
        var root = Directory.CreateTempSubdirectory("bot-media-");
        try
        {
            var config = new ConfigurationBuilder().AddInMemoryCollection(
                new Dictionary<string, string?> { ["ChatAttachments:RootPath"] = root.FullName }).Build();
            var images = new ChatImageAttachmentService(config, NullLogger<ChatImageAttachmentService>.Instance);
            var parser = new DocumentParsingService(null!, NullLogger<DocumentParsingService>.Instance);
            var files = new ChatFileAttachmentService(config, parser, NullLogger<ChatFileAttachmentService>.Instance);
            var service = new BotService(db, new ProjectAccessService(db), provider, provider, NullLogger<BotService>.Instance,
                new CodexModelPolicyService(db), provider, provider, images, files, new ImageOcrPolicyService(db), new TestOcr());
            var bot = Create("Alpha");
            var group = service.Create(user, new(Key(), 1, "图纸", "group", null, null, [bot], People: [guest.Id])).Id;
            using var png = new MemoryStream(Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aTYAAAAASUVORK5CYII="));
            using var text = new MemoryStream(Encoding.UTF8.GetBytes("TEST_FILE_BODY"));
            var img = await images.SaveDrawingAsync(guest, new FormFile(png, 0, png.Length, "file", "drawing.png"), default);
            var doc = await files.SaveAsync(guest, new FormFile(text, 0, text.Length, "file", "report.txt"), default);
            var input = new BotSend(Key(), "", ImageIds: [img.Id], FileIds: [doc.Id], Target: bot);
            await Assert.ThrowsAsync<BotError>(() => service.PostAsync(user, group, input, default));
            var post = await service.PostAsync(guest, group, input, default);
            Assert.Equal(post, await service.PostAsync(guest, group, input, default));
            Assert.NotNull(await service.ImageAsync(user, group, post, img.Id, default));
            Assert.Null(await service.ImageAsync(user, bot, post, img.Id, default));
            await service.Execute(service.Claim()!, default);
            var prompt = Assert.Single(provider.Inputs);
            Assert.Contains("TEST_FILE_BODY", prompt);
            Assert.Contains("OCR_SAMPLE", prompt);
            service.UpdateGroup(user, group, new(1, [bot], "none", []));
            await Assert.ThrowsAsync<BotError>(() => service.ImageAsync(guest, group, post, img.Id, default));
            service.UpdateGroup(user, group, new(2, [bot], "none", [guest.Id]));
            Assert.Null(await service.ImageAsync(guest, group, post, img.Id, default));
        }
        finally { root.Delete(true); }
    }

    [Fact]
    public async Task Shared_group_checks_invitation_history_permissions_and_target()
    {
        AddContact();
        var a = Create("Alpha");
        var b = Create("Beta");
        var file = bots.Detail(user, a).Files.Single(f => f.FileName == "MEMORY.md");
        bots.Save(user, a, new(file.FileName, file.Version, "PRIVATE_MEMORY"));
        var group = bots.Create(user, new(Key(), 1, "协作组", "group", null, null, [a])).Id;
        bots.Send(user, group, new(Key(), "PRIVATE_HISTORY"));
        Assert.Throws<BotError>(() => bots.Detail(guest, group));
        bots.Heartbeat(guest);
        Assert.Empty(bots.DirectoryFor(guest).Rooms);
        Assert.Throws<BotError>(() => bots.Direct(user, new(2, guest.Id)));
        var update = new BotGroupUpdate(1, [a,b], "none", [guest.Id]);
        var revision = bots.UpdateGroup(user, group, update).Revision;
        Assert.Equal(403, Assert.Throws<BotError>(() => bots.UpdateGroup(guest, group, update)).Status);
        var detail = bots.Detail(guest, group);
        Assert.False(detail.Room.IsOwner);
        Assert.Equal(2, detail.People.Length);
        Assert.Empty(detail.Room.Preview);
        Assert.Empty(detail.Messages);
        Assert.Empty(detail.Files);
        Assert.Throws<BotError>(() => bots.Detail(guest, a));
        Assert.Throws<BotError>(() => bots.Send(guest, group, new(Key(), "test", revision, Target: "bad")));
        bots.Send(guest, group, new(Key(), "@Alpha 核对", revision, [a], Target: b));
        var turn = bots.Claim()!;
        Assert.Equal(a, turn.BotId);
        Assert.Single(bots.Progress(user, group));
        var contact = Assert.Single(bots.DirectoryFor(user).Contacts);
        Assert.True(contact.Online);
        Assert.Equal(1, contact.Sessions);
        Assert.Equal("德民", Assert.Single(contact.ActiveProjects));
        await bots.Execute(turn, default);
        Assert.DoesNotContain("PRIVATE", Assert.Single(provider.Inputs));
        Assert.Equal("completed", bots.Detail(guest, group).Messages.Last().State);
        Assert.True(bots.Detail(guest, group).Messages.First().Mine);
        Assert.False(bots.Detail(user, group).Messages[1].Mine);
        bots.Send(guest, group, new(Key(), "单选", revision, [b], Target: b));
        var queued = bots.Claim()!;
        Assert.Equal(b, queued.BotId);
        revision = bots.UpdateGroup(user, group, update with { Revision = revision, People = [] }).Revision;
        Assert.Throws<BotError>(() => bots.Live(guest, group));
        await bots.Execute(queued, default);
        Assert.Single(provider.Inputs);
        bots.UpdateGroup(user, group, update with { Revision = revision });
        Assert.Empty(bots.Detail(guest, group).Messages);
        db.Deleteable<AiUserCodeProject>().Where(x => x.UserId == guest.Id).ExecuteCommand();
        Assert.Throws<BotError>(() => bots.Detail(guest, group));
        Assert.Empty(Assert.Single(bots.DirectoryFor(user).Contacts).Projects);
    }

    [Fact]
    public void Contacts_share_a_project_scoped_private_room_without_bots()
    {
        AddContact();
        var room = bots.Direct(user, new(1, guest.Id));
        var peer = bots.Direct(guest, new(1, user.Id));
        Assert.Equal(room.Id, peer.Id);
        Assert.Equal(guest.Username, room.Name);
        Assert.Equal(user.Username, peer.Name);
        Assert.True(peer.Direct);
        Assert.Throws<BotError>(() => bots.UpdateGroup(user, room.Id, new(1, [], "none")));
        Assert.Throws<BotError>(() => bots.Detail(other, room.Id));
        bots.Send(guest, room.Id, new(Key(), "@everyone 仅私聊"));
        Assert.Null(bots.Claim());
        Assert.Equal(guest.Username, Assert.Single(bots.Detail(user, room.Id).Messages).SenderName);
        Assert.Empty(bots.Library(user).Rooms);
        db.Deleteable<AiUserCodeProject>().Where(x => x.UserId == guest.Id).ExecuteCommand();
        Assert.Throws<BotError>(() => bots.Send(user, room.Id, new(Key(), "test")));
    }
}
