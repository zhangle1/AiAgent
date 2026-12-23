using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Bots;
using AiAgent.Backend.Dtos.Bots;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;

namespace AiAgent.Backend.Tests;

public sealed partial class BotRoomTests
{
    private readonly AuthenticatedUser customer = new("customer", "客户小陈", "customer");

    private void AddCustomer() => db.Insertable(new AiUser
        { Id = customer.Id, Username = customer.Username, Role = customer.Role }).ExecuteCommand();

    [Fact]
    public async Task Admin_manages_roles_without_giving_customers_project_permissions()
    {
        db.CodeFirst.InitTables<AiUserSession>();
        var auth = new AuthService(db, new ConfigurationBuilder().Build(), null!);
        var admin = new AdminService(db, auth);
        var access = new ProjectAccessService(db);
        const string password = "test-fixture-password";
        var created = await admin.CreateUserAsync(user, new() { Username = "新账号", Password = password, ProjectIds = [1], CanCommitCode = true }, default);
        Assert.Equal("user", created.User!.Role);
        var login = await auth.LoginAsync("新账号", password, default);
        Assert.True(login.User!.CanCommitCode);
        Assert.True(access.CanAccess(login.User, 1));
        var id = login.User.Id;
        Assert.Throws<UnauthorizedAccessException>(() => { _ = admin.UpdateUserPermissionsAsync(login.User, id, new() { Role = "admin" }, default); });
        Assert.Null((await admin.UpdateUserPermissionsAsync(user, user.Id, new() { Role = "user" }, default)).User);
        Assert.Null((await admin.UpdateUserPermissionsAsync(user, id, new() { Role = "bad" }, default)).User);
        Assert.Null((await admin.UpdateUserPermissionsAsync(user, id, new() { Role = "customer", ProjectIds = [1] }, default)).User);
        var changed = await admin.UpdateUserPermissionsAsync(user, id, new() { Role = "customer", Alias = "外部客户" }, default);
        Assert.Equal("customer", changed.User!.Role);
        Assert.Empty(changed.User.ProjectIds);
        Assert.False(changed.User.CanCommitCode);
        Assert.False(db.Queryable<AiUserSession>().Any(s => s.UserId == id && s.RevokedAt == null));
        var previous = new DefaultHttpContext();
        previous.Request.Headers.Authorization = "Bearer " + login.Token;
        Assert.Null(await auth.TryGetCurrentUserAsync(previous, default));
        Assert.False(db.Queryable<AiUserCodeProject>().Any(p => p.UserId == id));
        var client = (await auth.LoginAsync("新账号", password, default)).User!;
        Assert.True(client.IsCustomer);
        Assert.False(client.CanCommitCode);
        Assert.False((await admin.UpdateUserProjectsAsync(user, id, [1], default)).Succeeded);
        Assert.False((await admin.UpdateUserCodeCommitPermissionAsync(user, id, true, default)).Succeeded);
        Assert.Null((await auth.LoginPluginAsync("新账号", password, default)).Token);
        Assert.Null((await auth.LoginKunBuddyAsync("新账号", password, default)).Token);
        Assert.Equal("admin", (await admin.UpdateUserPermissionsAsync(user, id, new() { Role = "admin" }, default)).User!.Role);
        var promoted = (await auth.LoginAsync("新账号", password, default)).User!;
        Assert.True(promoted.IsAdministrator && promoted.CanCommitCode && access.CanAccess(promoted, 2));
        Assert.Equal("user", (await admin.UpdateUserPermissionsAsync(user, id, new() { Role = "user", ProjectIds = [1] }, default)).User!.Role);
        var restored = (await auth.LoginAsync("新账号", password, default)).User!;
        Assert.True(access.CanAccess(restored, 1));
        Assert.False(access.CanAccess(restored, 2) || restored.CanCommitCode);
        Assert.Equal("customer", (await admin.CreateUserAsync(user, new() { Username = "客户账号", Password = password, Role = "customer" }, default)).User!.Role);
        Assert.Equal("admin", (await admin.CreateUserAsync(user, new() { Username = "管理员账号", Password = password, Role = "admin" }, default)).User!.Role);
    }

    [Theory]
    [InlineData("GET", "sessions/list", false)]
    [InlineData("GET", "admin/users", false)]
    [InlineData("GET", "settings/ui", true)]
    [InlineData("PUT", "settings/ui", false)]
    [InlineData("GET", "settings", false)]
    [InlineData("GET", "chat/ws", false)]
    [InlineData("POST", "chat/complete", false)]
    [InlineData("GET", "code-repositories/projects", false)]
    [InlineData("GET", "bots/library", false)]
    [InlineData("PUT", "bots/rooms/x/group", false)]
    [InlineData("GET", "bots/rooms/x/history", false)]
    [InlineData("GET", "bots/rooms/x", true)]
    [InlineData("POST", "bots/rooms/x/messages", true)]
    [InlineData("POST", "bots/heartbeat", true)]
    [InlineData("GET", "bots/events", true)]
    [InlineData("GET", "chat/attachments/session/image", false)]
    public void Customer_endpoints_are_chat_only(string method, string suffix, bool expected)
    {
        var request = new DefaultHttpContext().Request;
        request.Method = method;
        request.Path = "/api/v1/" + suffix;
        Assert.Equal(expected, CustomerAccess.Allows(request));
    }

    [Fact]
    public void Customer_presence_reaches_staff_without_showing_project_activity()
    {
        AddContact();
        AddCustomer();
        using var employee = bots.Subscribe(guest);
        using var client = bots.Subscribe(customer);
        Assert.True(employee.Reader.TryRead(out var online));
        Assert.Equal("activity", online.Kind);
        Assert.Empty(bots.DirectoryFor(customer).Contacts);
        using var unrelated = bots.Subscribe(user);
        Assert.False(client.Reader.TryPeek(out _));
        var bot = bots.Create(guest, new(Key(), 1, "客服助手", "investigate-v1", "model", null, null));
        bots.Create(guest, new(Key(), 1, "售后群", "group", null, null, [bot.Id], People: [customer.Id]));
        Assert.Single(bots.DirectoryFor(customer).Contacts);
        while (client.Reader.TryRead(out _)) { }
        employee.Dispose();
        Assert.True(client.Reader.TryRead(out var offline));
        Assert.Equal("activity", offline.Kind);
        Assert.False(Assert.Single(bots.DirectoryFor(customer).Contacts).Online);
        bots.Heartbeat(guest, 0, "knowledge");
        Assert.True(client.Reader.TryRead(out _));
        Assert.Null(Assert.Single(bots.DirectoryFor(customer).Contacts).Activity);
        bots.Heartbeat(guest, 0, "chat");
        Assert.False(client.Reader.TryPeek(out _));
    }

    [Fact]
    public async Task Customer_sees_the_executed_model_and_public_actions_but_no_private_tool_data()
    {
        AddCustomer();
        var bot = bots.Create(user, new(Key(), 1, "调查员", "bug-v1", "codex:gpt-6.2-sol", null, null, "high"));
        var room = bots.Create(user, new(Key(), 1, "咨询", "group", null, null, [bot.Id], People: [customer.Id]));
        bots.Send(customer, room.Id, new(Key(), "@调查员 查询", room.Revision, [bot.Id]));
        var queued = bots.Detail(customer, room.Id).Messages.Last();
        Assert.Null(queued.Run);
        // Simulate a long queue and a model change after sending.
        var earlier = DateTime.UtcNow.AddHours(-1);
        db.Updateable<AiBotEntry>().SetColumns(x => x.CreatedAt == earlier).Where(x => x.Id == queued.Id).ExecuteCommand();
        bots.SetModel(user, bot.Id, new("model", null));
        provider.StreamGate = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var execution = bots.Execute(bots.Claim()!, default);
        try
        {
            var live = Assert.Single(bots.Progress(customer, room.Id));
            Assert.Equal("running", live.State);
            Assert.Equal("gpt-6.2-sol", live.Run!.Model);
            Assert.Equal("high", live.Run.Effort);
            Assert.Equal(3, live.Run.ToolCalls);
            Assert.InRange(live.Run.ElapsedMs, 0, 60000);
            Assert.Contains(live.Trace, s => s.Contains("正在搜索项目代码"));
            Assert.Contains(live.Trace, s => s.Contains("正在读取文件"));
            Assert.DoesNotContain("PRIVATE_", System.Text.Json.JsonSerializer.Serialize(bots.Live(customer, room.Id)));
        }
        finally
        {
            provider.StreamGate.SetResult();
            await execution;
        }
        var completed = bots.Detail(customer, room.Id).Messages.Last();
        Assert.Equal("completed", completed.State);
        Assert.Equal("gpt-6.2-sol", completed.Run!.Model);
        Assert.Equal(completed.Run, bots.Detail(customer, room.Id).Messages.Last().Run);
        var oldLog = "[\"PRIVATE_LEGACY\"]";
        db.Updateable<AiBotEntry>().SetColumns(x => x.Progress == oldLog).Where(x => x.Id == queued.Id).ExecuteCommand();
        var legacy = bots.Detail(customer, room.Id).Messages.Last();
        Assert.Null(legacy.Run);
        Assert.Empty(legacy.Trace);
        Assert.Equal("codex:gpt-6.2-sol", legacy.Model);
        Assert.Equal("PRIVATE_LEGACY", Assert.Single(bots.Detail(user, room.Id).Messages.Last().Trace));
    }

    [Fact]
    public async Task Ordinary_member_invites_customer_without_project_grants_and_customer_mentions_bot()
    {
        AddContact();
        AddCustomer();
        var access = new ProjectAccessService(db);
        Assert.Empty(access.GetAccessibleProjectIds(customer));
        Assert.False(access.CanAccess(customer, 1));
        Assert.Empty(bots.DirectoryFor(customer).Contacts);
        Assert.True(bots.DirectoryFor(guest).Contacts.Single(c => c.Id == customer.Id).Customer);
        Assert.Throws<BotError>(() => bots.Direct(customer, new(1, guest.Id)));
        var bot = bots.Create(guest, new(Key(), 1, "客服助手", "investigate-v1", "model", null, null));
        var room = bots.Create(guest, new(Key(), 1, "售后支持", "group", null, null, [bot.Id]));
        bots.Send(guest, room.Id, new(Key(), "INTERNAL_ONLY"));
        Assert.Throws<BotError>(() => bots.Detail(customer, room.Id));
        var updated = bots.UpdateGroup(guest, room.Id, new(1, [bot.Id], "none", [customer.Id]));
        var directory = bots.DirectoryFor(customer);
        Assert.Empty(directory.Projects);
        var contact = Assert.Single(directory.Contacts);
        Assert.Empty(contact.Projects);
        Assert.Empty(contact.ActiveProjects);
        Assert.Equal(0, contact.Sessions);
        Assert.Equal(guest.Id, contact.Id);
        Assert.Equal(0, Assert.Single(directory.Rooms).ProjectId);
        Assert.Equal(0, Assert.Single(bots.Inbox(customer)).ProjectId);
        Assert.Equal(0, bots.EventRoom(customer, room.Id)!.ProjectId);
        var detail = bots.Detail(customer, room.Id);
        Assert.Empty(detail.Project);
        Assert.Empty(detail.Host.Id);
        Assert.Empty(detail.Messages);
        Assert.Empty(detail.Members.Single().Preview);
        Assert.Throws<BotError>(() => bots.Detail(customer, bot.Id));
        Assert.Throws<BotError>(() => bots.Library(customer));
        Assert.Throws<BotError>(() => bots.UpdateGroup(customer, room.Id, new(updated.Revision, [bot.Id], "all", [])));
        bots.Send(customer, room.Id, new(Key(), "@客服助手 怎么处理", updated.Revision, [bot.Id]));
        await bots.Execute(bots.Claim()!, default);
        var prompt = Assert.Single(provider.Inputs);
        Assert.DoesNotContain("INTERNAL_ONLY", prompt);
        Assert.DoesNotContain("德民", prompt);
        Assert.Contains("怎么处理", prompt);
        Assert.Equal("completed", bots.Detail(customer, room.Id).Messages.Last().State);
        var answer = bots.Detail(customer, room.Id).Messages.Last();
        Assert.Equal("fixture-runtime", answer.Run!.Model);
        Assert.Null(answer.Model);
        Assert.Contains(answer.Trace, s => s.Contains("正在推理分析"));
        Assert.DoesNotContain("PRIVATE_", string.Join("", answer.Trace));
        var direct = bots.Direct(customer, new(2, guest.Id));
        Assert.Equal(0, direct.ProjectId);
        bots.Send(customer, direct.Id, new(Key(), "私聊"));
        Assert.Equal("私聊", bots.Detail(guest, direct.Id).Messages.Single().Body);
        bots.Send(guest, direct.Id, new(Key(), "收到"));
        Assert.Equal("收到", bots.Detail(customer, direct.Id).Messages.Last().Body);
        Assert.Null(bots.Claim());
        bots.UpdateGroup(guest, room.Id, new(updated.Revision, [bot.Id], "none", []));
        Assert.Null(bots.EventRoom(customer, room.Id));
        Assert.Throws<BotError>(() => bots.Live(customer, room.Id));
        Assert.Throws<BotError>(() => bots.Send(customer, room.Id, new(Key(), "removed")));
        Assert.False(access.CanAccess(customer, 1));
    }
}
