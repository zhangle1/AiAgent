using System.Text.RegularExpressions;
using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.Bots;

public sealed partial class BotService
{
    // The API host owns the queue. A pin must survive a restart without exposing a hostname or accepting a client path.
    private static readonly BotComputer Host = new(Key(new { Environment.MachineName, os = Environment.OSVersion.Platform }),
        "服务端 " + (OperatingSystem.IsWindows() ? "Windows" : OperatingSystem.IsMacOS() ? "macOS" : "Linux"));

    private static bool Local(AiBotRoom room) => string.IsNullOrEmpty(room.Computer) || room.Computer == Host.Id;
    private static void ValidateName(string name) =>
        Require(Regex.IsMatch(name, @"^[\p{L}\p{N}_-]{1,32}$") && !name.Equals("everyone", StringComparison.OrdinalIgnoreCase),
            "名称限 1–32 个中英文、数字、下划线或短横线，请避开 everyone。");

    public BotSummary Configure(AuthenticatedUser user, string id, BotSettings input)
    {
        lock (gate)
        {
            var bot = Room(user, id, true);
            if (input.Name != null)
            {
                var name = input.Name.Trim();
                ValidateName(name);
                Require(!db.Queryable<AiBotRoom>().Any(x => x.UserId == user.Id && x.ProjectId == bot.ProjectId &&
                    x.Id != id && x.Name == name), "项目中已有同名 Bot 或群组。", 409);
                bot.Name = name;
            }
            if (input.Computer != null)
            {
                Require(input.Computer == "" || input.Computer == Host.Id, "请选择已连接的执行电脑。");
                bot.Computer = input.Computer;
            }
            if (input.Enabled.HasValue) bot.Paused = !input.Enabled.Value;
            if (input.AutoMemory.HasValue) bot.AutoMemory = input.AutoMemory;
            if (input.PatrolHours.HasValue)
            {
                Require(input.PatrolHours is 0 or 1 or 4 or 12 or 24, "不支持该巡视间隔。");
                bot.PatrolHours = input.PatrolHours;
            }
            if (input.InactiveDays.HasValue)
            {
                Require(input.InactiveDays is 3 or 5 or 7 or 14 or 30, "请选择有效的无活动天数。");
                bot.InactiveDays = input.InactiveDays;
            }
            db.Updateable(bot).UpdateColumns(x => new { x.Name, x.Paused, x.Computer, x.AutoMemory, x.PatrolHours, x.InactiveDays }).ExecuteCommand();
            Wake();
            return Summary(bot);
        }
    }

    private DateTime lastMaintenance;

    internal void RunSchedules(DateTime now)
    {
        var day = now.AddHours(8).Date;
        var nightly = day != lastMaintenance;
        var candidates = db.Queryable<AiBotRoom>().Where(x => x.Template != "group" && (x.Paused == null || x.Paused == false)
            && (x.PatrolHours > 0 || (nightly && (x.AutoMemory == null || x.AutoMemory == true)))).ToList();
        foreach (var candidate in candidates.Where(Local))
        {
            try
            {
                var account = db.Queryable<AiUser>().First(x => x.Id == candidate.UserId && x.IsDisabled == false);
                if (account == null) continue;
                var user = new AuthenticatedUser(account.Id, account.Username, account.Role);
                lock (gate)
                {
                    var bot = Room(user, candidate.Id, true);
                    if (bot.Paused == true || !Local(bot)) continue;
                    if (bot.PatrolHours is > 0)
                    {
                        var previous = db.Queryable<AiBotPatrol>().First(x => x.BotId == bot.Id);
                        if (previous == null || Utc(previous.CheckedAt).AddHours(bot.PatrolHours.Value) <= now) Patrol(user, bot.Id);
                    }
                    if (nightly && bot.AutoMemory != false) MaintainMemory(bot, now);
                }
            }
            catch (BotError) { /* Access may have been revoked since scheduling. */ }
            catch (Exception ex) { logger.LogWarning("Bot maintenance failed ({Kind})", ex.GetType().Name); }
        }
        lastMaintenance = day;
    }
}
