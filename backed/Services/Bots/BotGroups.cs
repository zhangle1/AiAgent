using System.Text.Json;
using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.Bots;

public sealed partial class BotService
{
    // The last entry before joining is exclusive. Rejoining never revives an old member session.
    private sealed record GroupPolicy(int Revision, string ReplyTo, Dictionary<string, long> JoinedAfter);
    private static GroupPolicy Policy(AiBotRoom room) => room.GroupPolicy is null
        ? new(1, "none", []) : JsonSerializer.Deserialize<GroupPolicy>(room.GroupPolicy)!;

    private static long Boundary(AiBotRoom room, string botId) => Policy(room).JoinedAfter.GetValueOrDefault(botId);

    private string[] ValidateGroup(AuthenticatedUser user, long projectId, string[]? ids, string replyTo)
    {
        if (ids is not { Length: >= 1 and <= 8 }) throw new BotError("每个群组请选择 1–8 个 Bot。");
        var members = Members(user, projectId, ids).Select(x => x.Id).ToArray();
        Require(replyTo is "none" or "all" || members.Contains(replyTo), "请选择群内的默认回复成员。");
        return members;
    }

    public BotSummary UpdateGroup(AuthenticatedUser user, string id, BotGroupUpdate input)
    {
        lock (gate)
        {
            var room = Room(user, id);
            Require(room.Template == "group", "请选择群组。");
            var participants = People(room);
            Require(room.UserId == user.Id && !participants.Direct, "仅群主可以管理群成员。", 403);
            var guests = input.People == null ? participants.Joined.Keys.ToArray() : ValidatePeople(user, room.ProjectId, input.People);
            var policy = Policy(room);
            Require(policy.Revision == input.Revision, "群设置已更新，请重新打开群设置。", 409);
            var ids = ValidateGroup(user, room.ProjectId, input.Members, input.ReplyTo);
            var previous = MemberIds(room);
            if (ids.SequenceEqual(previous) && policy.ReplyTo == input.ReplyTo && participants.Joined.Keys.ToHashSet().SetEquals(guests)) return Summary(room);

            var removed = previous.Except(ids).ToArray();
            var departed = participants.Joined.Keys.Except(guests).ToArray();
            if (departed.Length > 0)
            {
                var receipts = Receipts(room);
                foreach (var person in departed) receipts.Remove(person);
                room.Inbox = JsonSerializer.Serialize(receipts, InboxJson);
            }
            var last = db.Queryable<AiBotEntry>().Where(x => x.RoomId == id).OrderByDescending(x => x.Id).Select(x => x.Id).First();
            if (guests.Length > 0 || room.Participants != null)
            {
                var joined = guests.ToDictionary(k => k, k => participants.Joined.GetValueOrDefault(k, last));
                var cutoff = guests.Any(k => !participants.Joined.ContainsKey(k)) ? last : participants.SharedAfter;
                room.Participants = JsonSerializer.Serialize(new Participants(joined, cutoff));
            }
            var boundaries = ids.ToDictionary(key => key, key => previous.Contains(key) ? policy.JoinedAfter.GetValueOrDefault(key) : last);
            room.GroupPolicy = JsonSerializer.Serialize(new GroupPolicy(policy.Revision + 1, input.ReplyTo, boundaries));
            room.Members = string.Join(",", ids);
            room.UpdatedAt = DateTime.UtcNow;
            var stopping = new List<long>();
            db.Ado.BeginTran();
            try
            {
                db.Updateable(room).UpdateColumns(x => new { x.Members, x.GroupPolicy, x.Participants, x.UpdatedAt, x.Inbox }).ExecuteCommand();
                if (removed.Length > 0 || departed.Length > 0)
                {
                    var pending = db.Queryable<AiBotEntry>().Where(x => x.RoomId == id && (x.State == "running" || x.State == "queued"))
                        .Select(x => new { x.Id, x.BotId, x.ParentId, x.State }).ToList();
                    var parents = pending.Select(x => x.ParentId).Distinct().ToList();
                    var revoked = new HashSet<long>();
                    if (departed.Length > 0 && parents.Count > 0)
                        revoked = db.Queryable<AiBotEntry>().Where(x => x.RoomId == id && parents.Contains(x.Id) && departed.Contains(x.SenderId!))
                            .Select(x => x.Id).ToList().ToHashSet();
                    var cancel = pending.Where(x => removed.Contains(x.BotId) || revoked.Contains(x.ParentId)).ToList();
                    stopping = cancel.Where(x => x.State == "running").Select(x => x.Id).ToList();
                    var queued = cancel.Where(x => x.State == "queued").Select(x => x.Id).ToList();
                    if (queued.Count > 0)
                        db.Updateable<AiBotEntry>().SetColumns(x => x.State == "stopped")
                            .Where(x => queued.Contains(x.Id) && x.State == "queued").ExecuteCommand();
                    if (stopping.Count > 0)
                        db.Updateable<AiBotEntry>().SetColumns(x => x.State == "stopping")
                            .Where(x => stopping.Contains(x.Id) && x.State == "running").ExecuteCommand();
                }
                db.Ado.CommitTran();
            }
            catch { db.Ado.RollbackTran(); throw; }
            foreach (var entry in stopping)
                if (running.TryGetValue(entry, out var source)) source.Cancel();
            Changed(room, departed);
            return Summary(room);
        }
    }

    private static bool CurrentMember(AiBotRoom room, AiBotEntry turn) =>
        room.Id == turn.BotId || (MemberIds(room).Contains(turn.BotId) && turn.ParentId > Boundary(room, turn.BotId!));

    private BotMessage[] Messages(AiBotRoom room, AiBotRoom[] members, List<AiBotEntry> rows, string viewer, bool customer)
    {
        var authors = members.ToDictionary(m => m.Id, m => new { m.Name, m.Template });
        var former = rows.Select(x => x.BotId).OfType<string>().Except(authors.Keys).ToArray();
        if (former.Length > 0)
            foreach (var bot in db.Queryable<AiBotRoom>().Where(x => former.Contains(x.Id) && x.UserId == room.UserId &&
                x.ProjectId == room.ProjectId).Select(x => new { x.Id, x.Name, x.Template }).ToList())
                authors[bot.Id] = new { bot.Name, bot.Template };
        var senders = rows.Where(x => x.BotId == null).Select(x => x.SenderId ?? room.UserId).Distinct().ToList();
        var labels = senders.Count == 0 ? new Dictionary<string,string>() : db.Queryable<AiAgent.Backend.Entities.Auth.AiUser>()
            .Where(x => senders.Contains(x.Id)).Select(x => new { x.Id, x.Username, x.Alias }).ToList()
            .ToDictionary(u => u.Id, u => string.IsNullOrWhiteSpace(u.Alias) ? u.Username : u.Alias);
        return rows.Take(80).Reverse().Select(x =>
        {
            var author = x.BotId == null ? null : authors.GetValueOrDefault(x.BotId);
            var (trace, run) = ReadProgress(x.Progress, x.State, customer);
            // Only completed built-in Codex turns have an unambiguous public model ID in legacy history.
            var hideConfig = customer && !(run == null && x.State == "completed" && IsCodex(x.Model) &&
                Chat.CodexModelPolicyService.IsBuiltinModel(x.Model![CodexPrefix.Length..]));
            return new BotMessage(x.Id, x.BotId, x.ParentId, x.RetryOf, x.State, x.Body, Utc(x.CreatedAt),
                hideConfig ? null : x.Model, hideConfig ? null : x.Effort, author?.Name, author?.Template,
                viewer == room.UserId && (x.State is "failed" or "stopped" or "uncertain") && CurrentMember(room, x),
                trace,
                x.BotId == null ? labels.GetValueOrDefault(x.SenderId ?? room.UserId, "群成员") : null,
                (x.SenderId ?? room.UserId) == viewer, ReadAttachments(x), run);
        }).ToArray();
    }
}
