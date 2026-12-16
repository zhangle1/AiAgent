using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Entities.Task;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.Bots;

public sealed partial class BotService
{
    private sealed record Evidence(string Key, string Source, string Title, string Detail, string Reason, string Ask);

    // Same ownership boundary as the task panel. Only read summaries, never open external links.
    private IEnumerable<Evidence> EvidenceFor(AiBotRoom room)
    {
        var tasks = db.Queryable<AiProjectTask>().Where(x => x.UserId == room.UserId && x.CodeProjectId == room.ProjectId &&
            x.IsDeleted == false && (x.Status == "todo" || x.Status == "in_progress" || x.Status == "in_review"))
            .OrderByDescending(x => x.UpdatedAt).OrderByDescending(x => x.Id).Take(8).ToList();
        var changes = db.Queryable<AiCodeChangeSet>().Where(x => x.UserId == room.UserId && x.ProjectId == room.ProjectId &&
            (x.IsDeleted == false || x.IsDeleted == null)).OrderByDescending(x => x.UpdatedAt).OrderByDescending(x => x.Id).Take(4).ToList();
        var pending = tasks.Select(t =>
        {
            var state = t.Status switch { "in_progress" => "进行中", "in_review" => "评审中", _ => "待办" };
            var idle = t.UpdatedAt <= DateTime.UtcNow.AddDays(-(room.InactiveDays ?? 5));
            return new Evidence(Key(new { task = t.Id, t.Title, t.Status, t.UpdatedAt }), $"任务 #{t.Id}", t.Title,
                $"{state} {Short(t.Description, 450)}", idle ? $"任务已至少 {room.InactiveDays ?? 5} 天无活动，建议确认阻塞点。" : $"任务仍为「{state}」，建议核对验收条件和下一步。", "列出需要确认的风险、验收步骤和下一步。");
        });
        var review = changes.Where(c => !string.IsNullOrWhiteSpace(c.Title)).Select(c =>
            new Evidence(Key(new { change = c.Id, c.Title, c.Status, c.UpdatedAt }), $"变更 #{c.Id}", c.Title!,
                $"{c.Status} {Short(c.Summary, 450)}", $"近期变更记录的状态为「{c.Status ?? "未标注"}」，可检查影响范围。", "根据已有变更摘要列出回归风险和验证步骤。"));
        return room.Template is "review-v1" or "pr-v1" or "release-v1" or "notes-v1" or "ci-v1" or "dependency-v1"
            ? review.Concat(pending) : pending.Concat(review);
    }

    private BotSuggestion? CurrentSuggestion(AiBotRoom room, string? key)
    {
        if (key == "") return null;
        var item = EvidenceFor(room).FirstOrDefault(x => key == null || x.Key == key);
        return item == null ? null : new(item.Key, item.Title, item.Reason, item.Source,
            $"请核对{item.Source}「{item.Title}」，{item.Ask}");
    }

    public void Patrol(AuthenticatedUser user, string id)
    {
        lock (gate)
        {
            var room = Room(user, id, true);
            Require(room.Paused != true && Local(room), "Bot 已暂停或执行电脑不可用。", 409);
            var previous = db.Queryable<AiBotPatrol>().First(x => x.BotId == id);
            var key = CurrentSuggestion(room, null)?.Key ?? "";
            var row = new AiBotPatrol { BotId = id, EvidenceKey = key, Dismissed = previous?.EvidenceKey == key && previous.Dismissed };
            if (previous == null) db.Insertable(row).ExecuteCommand();
            else db.Updateable(row).ExecuteCommand();
        }
    }

    public void Dismiss(AuthenticatedUser user, string id, string key)
    {
        lock (gate)
        {
            Room(user, id, true);
            db.Updateable<AiBotPatrol>().SetColumns(x => x.Dismissed == true)
                .Where(x => x.BotId == id && x.EvidenceKey == key).ExecuteCommand();
        }
    }
}
