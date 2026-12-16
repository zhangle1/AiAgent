using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Services.Bots;

namespace AiAgent.Backend.Tests;

public sealed partial class BotRoomTests
{
    [Fact]
    public async Task Pause_holds_queued_work_across_groups_without_interrupting_current_response()
    {
        var a = Create("甲");
        var b = Create("乙");
        var room = Group(a, b);
        Assert.Throws<BotError>(() => bots.Configure(other, a, new(Name: "非法")));
        Assert.Throws<BotError>(() => bots.Configure(user, a, new(Name: "乙")));
        Assert.Throws<BotError>(() => bots.Configure(user, a, new(Name: "everyone")));
        Assert.Throws<BotError>(() => bots.Configure(user, a, new(Computer: "foreign")));
        bots.Send(user, a, new(Key(), "首个任务"));
        var current = bots.Claim()!;
        bots.Send(user, room, new(Key(), "@everyone 继续"));
        var paused = bots.Configure(user, a, new(Name: "新甲", Enabled: false));
        Assert.False(paused.Enabled);
        Assert.Throws<BotError>(() => bots.Send(user, a, new(Key(), "暂停时发送")));
        await bots.Execute(current, default);
        Assert.Equal("completed", bots.Detail(user, a).Messages.Last().State);
        var otherMember = bots.Claim()!;
        Assert.Equal(b, otherMember.BotId);
        await bots.Execute(otherMember, default);
        Assert.Null(bots.Claim());
        Assert.Throws<BotError>(() => bots.Send(user, room, new(Key(), "@新甲 继续", Recipients: [a])));
        bots.Configure(user, a, new(Enabled: true, Computer: bots.Detail(user, a).Host.Id));
        var resumed = bots.Claim()!;
        Assert.Equal(a, resumed.BotId);
        await bots.Execute(resumed, default);
        Assert.Null(bots.Claim());
        Assert.Contains(bots.Detail(user, room).Messages, m => m.BotName == "新甲" && m.State == "completed");
    }

    [Fact]
    public async Task Memory_is_versioned_private_and_recalled_after_nightly_maintenance()
    {
        var a = Create("助手");
        var b = Create("助手乙");
        var room = Group(a, b);
        async Task Ask(string id, string body)
        {
            bots.Send(user, id, new(Key(), body));
            await bots.Execute(bots.Claim()!, default);
        }
        BotFile Read(string name) => bots.Detail(user, a).Files.Single(f => f.FileName == name);
        Assert.Throws<BotError>(() => bots.Save(user, a, new("bot.json", 0, "anything")));
        Assert.Throws<BotError>(() => bots.Save(user, a, new("memory/../SOUL.md", 0, "x")));
        Assert.Contains("SOUL.md", Read("AGENTS.md").Body);
        Assert.Contains("AGENTS.md", Read("CLAUDE.md").Body);
        await Ask(a, "记住：报工优先核对数量");
        Assert.Contains("报工优先核对数量", Read("MEMORY.md").Body);
        await Ask(a, "记住：报工优先核对数量");
        Assert.Equal(2, bots.History(user, a, "MEMORY.md").Length);
        await Ask(a, "记住：密码 abc");
        Assert.DoesNotContain("abc", Read("MEMORY.md").Body);
        await Ask(a, "查看主对话私有任务");
        Assert.Contains("查看主对话私有任务", Read("memory/工作日志.md").Body);
        bots.Configure(user, a, new(PatrolHours: 4, InactiveDays: 7));
        bots.RunSchedules(DateTime.UtcNow.AddDays(1));
        Assert.NotNull(bots.Detail(user, a).CheckedAt);
        Assert.Empty(Read("memory/工作日志.md").Body);
        Assert.Contains("查看主对话私有任务", Read("memory/近期.md").Body);
        await Ask(room, "@助手 群内任务");
        Assert.DoesNotContain("查看主对话私有任务", provider.Inputs.Last());
        Assert.DoesNotContain("群内任务", Read("memory/工作日志.md").Body);
        await Ask(a, "继续上个任务");
        Assert.Contains("recentWork", provider.Inputs.Last());
        Assert.Contains("查看主对话私有任务", provider.Inputs.Last().Split("sources")[0]);
        bots.Configure(user, a, new(AutoMemory: false));
        await Ask(a, "记住：不应保留");
        Assert.DoesNotContain("不应保留", Read("MEMORY.md").Body);
        Assert.DoesNotContain("查看主对话私有任务", provider.Inputs.Last().Split("sources")[0]);
        Assert.Empty(bots.Detail(user, b).Files.Single(f => f.FileName == "MEMORY.md").Body);
    }

    [Fact]
    public async Task Partial_text_is_visible_during_llm_turn_and_progress_remains_after_completion()
    {
        var id = Create("进度");
        bots.Send(user, id, new(Key(), "状态"));
        provider.PauseNext = true;
        var entry = bots.Claim()!;
        var running = bots.Execute(entry, default);
        var partial = bots.Detail(user, id).Messages.Last();
        Assert.Throws<BotError>(() => bots.Progress(other, id));
        Assert.Equal(partial.Body, Assert.Single(bots.Progress(user, id)).Body);
        Assert.Equal("running", partial.State);
        Assert.Equal("o", partial.Body);
        Assert.Contains(partial.Trace, line => line.Contains("正在生成回答"));
        bots.Control(user, id, entry.Id, false);
        await running;
        Assert.Equal("stopped", bots.Detail(user, id).Messages.Last().State);
        bots.Control(user, id, entry.Id, true);
        await bots.Execute(bots.Claim()!, default);
        var reply = bots.Detail(user, id).Messages.Last();
        Assert.Equal("ok", reply.Body);
        Assert.Empty(bots.Progress(user, id));
        Assert.True(reply.Trace.Length >= 3);
    }
}
