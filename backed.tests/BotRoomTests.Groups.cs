using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Services.Bots;

namespace AiAgent.Backend.Tests;

public sealed partial class BotRoomTests
{
    [Fact]
    public void Reply_policy_is_versioned_and_duplicate_delivery_precedes_revision_check()
    {
        var a = Create("甲");
        var b = Create("乙");
        var room = Group(a, b);
        db.Updateable<AiBotRoom>().SetColumns(x => x.GroupPolicy == null).Where(x => x.Id == room).ExecuteCommand();
        Assert.Equal("none", bots.Detail(user, room).Room.ReplyTo);
        var note = new BotSend(Key(), "旧群公告");
        var id = bots.Send(user, room, note);
        Assert.Null(bots.Claim());
        Assert.Throws<BotError>(() => bots.UpdateGroup(other, room, new(1, [a, b], "all")));
        Assert.Throws<BotError>(() => bots.UpdateGroup(user, room, new(1, [a, a], "all")));
        Assert.Throws<BotError>(() => bots.UpdateGroup(user, room, new(1, [a, b], "unknown")));
        var foreign = Create("跨项目", 2);
        Assert.Throws<BotError>(() => bots.UpdateGroup(user, room, new(1, [a, foreign], "none")));
        var updated = bots.UpdateGroup(user, room, new(1, [a, b], a));
        Assert.Equal(2, updated.Revision);
        Assert.Equal(409, Assert.Throws<BotError>(() => bots.UpdateGroup(user, room, new(1, [a, b], "all"))).Status);
        Assert.Equal(id, bots.Send(user, room, note));
        Assert.Equal(409, Assert.Throws<BotError>(() => bots.Send(user, room, new(Key(), "过期"))).Status);
        Assert.Equal(409, Assert.Throws<BotError>(() => bots.Send(user, room, new(Key(), "错误预览", 2, [b]))).Status);
        Assert.Throws<BotError>(() => bots.Send(user, room, new(Key(), "@everyone @不存在", 2)));
        Assert.Single(bots.Detail(user, room).Messages);
        bots.Send(user, room, new(Key(), "默认回复", 2, [a]));
        bots.Send(user, room, new(Key(), "@乙 @乙 仅乙回复", 2, [b]));
        Assert.Equal(a, bots.Claim()!.BotId);
        Assert.Equal(b, bots.Claim()!.BotId);
        Assert.Null(bots.Claim());
        bots.UpdateGroup(user, room, new(2, [a, b], "all"));
        var post = bots.Send(user, room, new(Key(), "广播", 3, [a, b]));
        Assert.Equal(2, bots.Detail(user, room).Messages.Count(m => m.ParentId == post));
    }

    [Fact]
    public async Task Leaving_cancels_only_departing_turns_and_rejoining_starts_clean()
    {
        var a = Create("甲");
        var b = Create("乙");
        var c = Create("丙");
        var room = Group(a, b);
        bots.Send(user, room, new(Key(), "@甲 BEFORE_JOIN"));
        await bots.Execute(bots.Claim()!, default);
        bots.Send(user, room, new(Key(), "@everyone OLD_PENDING"));
        bots.Send(user, room, new(Key(), "@甲 继续"));
        provider.PauseNext = true;
        var running = bots.Claim()!;
        var execution = bots.Execute(running, default);
        Assert.False(execution.IsCompleted);
        bots.UpdateGroup(user, room, new(1, [b, c], "none"));
        await execution.WaitAsync(TimeSpan.FromSeconds(5));
        await bots.Execute(bots.Claim()!, default);
        Assert.Null(bots.Claim());
        var rows = bots.Detail(user, room).Messages;
        Assert.Equal(2, rows.Count(m => m.BotId == a && m.State == "stopped" && !m.CanRetry));
        Assert.Contains(rows, m => m.BotName == "甲" && m.State == "completed");
        Assert.Contains(rows, m => m.BotName == "乙" && m.State == "completed");
        bots.UpdateGroup(user, room, new(2, [a, b, c], "all"));
        Assert.Throws<BotError>(() => bots.Control(user, room, running.Id, true));
        bots.Send(user, room, new(Key(), "NEW_ROUND", 3));
        while (bots.Claim() is { } turn) await bots.Execute(turn, default);
        Assert.DoesNotContain("BEFORE_JOIN", provider.Inputs[^3]);
        Assert.Contains("BEFORE_JOIN", provider.Inputs[^2]);
        Assert.DoesNotContain("BEFORE_JOIN", provider.Inputs[^1]);
    }

    [Fact]
    public async Task Default_member_keeps_codex_session_until_removed_and_rejoined()
    {
        var a = bots.Create(user, new(Key(), 1, "调查员", "bug-v1", "codex:gpt-6.2-sol", null, null, "high")).Id;
        var b = Create("乙");
        var c = Create("丙");
        var room = bots.Create(user, new(Key(), 1, "调查组", "group", null, null, [a, b], ReplyTo: a));
        bots.Send(user, room.Id, new(Key(), "BEFORE_REMOVAL"));
        await bots.Execute(bots.Claim()!, default);
        bots.UpdateGroup(user, room.Id, new(1, [a, b, c], a));
        bots.Send(user, room.Id, new(Key(), "FOLLOWUP", 2));
        await bots.Execute(bots.Claim()!, default);
        bots.UpdateGroup(user, room.Id, new(2, [b, c], "none"));
        Assert.Contains(bots.Detail(user, room.Id).Messages, m => m.BotName == "调查员" && m.BotTemplate == "bug-v1");
        bots.UpdateGroup(user, room.Id, new(3, [a, b, c], a));
        bots.Send(user, room.Id, new(Key(), "AFTER_REJOIN", 4));
        await bots.Execute(bots.Claim()!, default);
        var requests = provider.CodexRequests;
        Assert.Equal(3, requests.Count);
        Assert.Equal(requests[0].SessionId, requests[1].SessionId);
        Assert.NotEqual(requests[0].SessionId, requests[2].SessionId);
        Assert.Contains("BEFORE_REMOVAL", requests[1].Message);
        Assert.DoesNotContain("BEFORE_REMOVAL", requests[2].Message);
    }

    [Fact]
    public async Task Queued_group_turn_only_sees_replies_published_at_submission()
    {
        var group = Group(Create("甲"), Create("乙"));
        bots.Send(user, group, new(Key(), "@甲 FIRST"));
        var first = bots.Claim()!;
        bots.Send(user, group, new(Key(), "@乙 SECOND"));
        await bots.Execute(first, default);
        await bots.Execute(bots.Claim()!, default);
        Assert.Contains("FIRST", provider.Inputs[1]);
        Assert.DoesNotContain("\"text\":\"ok\"", provider.Inputs[1]);
        bots.Send(user, group, new(Key(), "@乙 THIRD"));
        await bots.Execute(bots.Claim()!, default);
        Assert.Contains("\"text\":\"ok\"", provider.Inputs[2]);
    }
}
