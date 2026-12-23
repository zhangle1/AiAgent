using System.Text.Json;
using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Entities.Chat;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Chat;

namespace AiAgent.Backend.Services.Bots;

public sealed partial class BotService
{
    private sealed record Participants(Dictionary<string,long> Joined, long SharedAfter, bool Direct = false);
    private static Participants People(AiBotRoom room) => room.Participants == null
        ? new([], 0) : JsonSerializer.Deserialize<Participants>(room.Participants)!;
    private static long Floor(AiBotRoom room, string viewer) =>
        viewer == room.UserId ? 0 : People(room).Joined.GetValueOrDefault(viewer, long.MaxValue);
    private static string Display(AiUser user) => string.IsNullOrWhiteSpace(user.Alias) ? user.Username : user.Alias;

    private AuthenticatedUser Account(string id)
    {
        var u = db.Queryable<AiUser>().First(x => x.Id == id && x.IsDisabled == false) ?? throw new BotError("成员不可用。", 403);
        return new(u.Id, u.Username, u.Role);
    }

    private string[] ValidatePeople(AuthenticatedUser owner, long project, string[] ids)
    {
        Require(ids.Length <= 32 && ids.All(x => !string.IsNullOrWhiteSpace(x) && x != owner.Id) &&
            ids.Distinct().Count() == ids.Length, "请选择最多 32 位不同的项目成员或客户。");
        foreach (var id in ids)
            Require(CanParticipate(Account(id), project), "成员不可用或没有该项目的访问权限。", 403);
        return ids;
    }

    private BotPerson[] Roster(AiBotRoom room)
    {
        if (room.Template != "group") return [];
        var ids = People(room).Joined.Keys.Prepend(room.UserId).ToArray();
        var users = db.Queryable<AiUser>().Where(x => ids.Contains(x.Id))
            .Select(x => new AiUser { Id = x.Id, Username = x.Username, Alias = x.Alias }).ToList();
        return users.OrderBy(x => Array.IndexOf(ids, x.Id)).Select(x => new BotPerson(x.Id, Display(x))).ToArray();
    }

    private BotSummary VisibleRoom(AiBotRoom room, string viewer, Dictionary<string, string>? names = null)
    {
        var summary = Summary(room);
        if (summary.Direct)
        {
            var peer = room.UserId == viewer ? summary.People.Single() : room.UserId;
            var name = names == null ? Roster(room).FirstOrDefault(p => p.Id == peer)?.Name : names.GetValueOrDefault(peer);
            summary = summary with { Name = name ?? "联系人", People = [peer] };
        }
        // The last preview may predate the invitation.
        return WithReceipt(room, room.UserId == viewer ? summary : summary with { IsOwner = false, Preview = "" }, viewer);
    }

    private AiBotRoom[] VisibleRooms(AuthenticatedUser user, List<long> projects, bool groupsOnly)
    {
        // Zero is reserved for person-to-person rooms. Always check the parsed participants too.
        var scopes = projects.Append(0L).ToList();
        // Reduce the transferred rows first. The parsed membership boundary below is still authoritative.
        var key = JsonSerializer.Serialize(user.Id) + ":";
        var query = db.Queryable<AiBotRoom>().Where(x => scopes.Contains(x.ProjectId) &&
            (x.UserId == user.Id || (x.Template == "group" && x.Participants != null && x.Participants.Contains(key))));
        if (groupsOnly) query = query.Where(x => x.Template == "group");
        return query.OrderByDescending(x => x.UpdatedAt).ToList().Where(x =>
            (x.ProjectId != 0 || IsPersonalDirect(x)) && Floor(x, user.Id) != long.MaxValue).ToArray();
    }

    private static bool IsPersonalDirect(AiBotRoom room) => room.ProjectId == 0 && room.Template == "group" &&
        People(room) is { Direct: true, Joined.Count: 1 } && MemberIds(room).Length == 0;

    public BotSummary Direct(AuthenticatedUser user, BotDirect input)
    {
        if (user.IsCustomer)
        {
            lock (gate) return CustomerDirect(user, input.UserId);
        }
        Require(!string.IsNullOrWhiteSpace(input.UserId) && input.UserId != user.Id, "请选择其他联系人。");
        // Legacy clients can reopen scoped rooms. New clients always send just the peer.
        if (input.ProjectId != 0)
        {
            Require(access.CanAccess(user, input.ProjectId), "项目不可用。", 403);
            ValidatePeople(user, input.ProjectId, [input.UserId]);
        }
        else Account(input.UserId);
        var pair = new[] { user.Id, input.UserId }.Order(StringComparer.Ordinal).ToArray();
        var id = Key(new { direct = pair, input.ProjectId });
        lock (gate)
        {
            var room = db.Queryable<AiBotRoom>().First(x => x.Id == id);
            // An account converted from staff can no longer own the project side of a direct chat.
            if (room != null && room.UserId == input.UserId && Account(input.UserId).IsCustomer)
            {
                id = Key(new { direct = pair, input.ProjectId, staff = user.Id });
                room = db.Queryable<AiBotRoom>().First(x => x.Id == id);
            }
            if (room == null)
            {
                room = new AiBotRoom { Id = id, UserId = user.Id, Name = "私聊", Template = "group", ProjectId = input.ProjectId,
                    Participants = JsonSerializer.Serialize(new Participants(new() { [input.UserId] = 0 }, 0, true)) };
                db.Insertable(room).ExecuteCommand();
            }
            return VisibleRoom(room, user.Id);
        }
    }

    public void Heartbeat(AuthenticatedUser user, int idleSeconds = 0, string? activity = null) =>
        feed.Heartbeat(user.Id, idleSeconds, activity, user.IsCustomer);
    internal void CheckPresence() => feed.CheckPresence();

    public BotDirectory DirectoryFor(AuthenticatedUser user, bool includeRooms = true)
    {
        if (user.IsCustomer) return CustomerDirectory(user, includeRooms);
        var allowed = access.GetAccessibleProjectIds(user);
        var projects = allowed.Count == 0 ? new Dictionary<long, string>() :
            db.Queryable<AiCodeProject>().Where(x => allowed.Contains(x.Id) && !x.IsDeleted)
            .Select(x => new { x.Id, x.DisplayName }).ToList().ToDictionary(x => x.Id, x => x.DisplayName);
        var ids = projects.Keys.ToList();
        var grants = ids.Count == 0 ? null : db.Queryable<AiUserCodeProject>().Where(x => ids.Contains(x.CodeProjectId))
            .Select(x => new { x.UserId, x.CodeProjectId }).ToList().ToLookup(x => x.UserId, x => x.CodeProjectId);
        var users = db.Queryable<AiUser>().Where(x => x.Id != user.Id && !x.IsDisabled)
            .Select(x => new AiUser { Id = x.Id, Username = x.Username, Alias = x.Alias, Role = x.Role }).ToList();
        var commands = db.Queryable<AiChatCommand>().Where(x => x.Status == "running")
            .Select(x => new AiChatCommand { SessionId = x.SessionId, InstanceId = x.InstanceId, Status = x.Status }).ToList()
            .Where(ChatCommandStore.IsCurrentRunning).Select(x => x.SessionId).OfType<string>()
            .Union(feed.RunningDeliveries).ToList();
        var active = new List<(string User, long Project, string Session)>();
        if (commands.Count > 0)
            active.AddRange(db.Queryable<AiChatSession>().Where(x => commands.Contains(x.Id) && x.CodeProjectId != null && !x.IsDeleted && !x.IsArchived)
                .Select(x => new { x.UserId, x.CodeProjectId, x.Id }).ToList()
                .Select(x => (x.UserId, x.CodeProjectId ?? 0, x.Id)));
        var turns = db.Queryable<AiBotEntry>().Where(x => x.State == "running" || x.State == "stopping")
            .Select(x => new { x.RoomId, x.ParentId }).ToList();
        if (turns.Count > 0)
        {
            var rooms = turns.Select(t => t.RoomId).Distinct().ToList();
            var posts = turns.Select(t => t.ParentId).Distinct().ToList();
            var senders = db.Queryable<AiBotEntry>().Where(x => posts.Contains(x.Id)).Select(x => new { x.Id, x.SenderId })
                .ToList().ToDictionary(x => x.Id, x => x.SenderId);
            foreach (var r in db.Queryable<AiBotRoom>().Where(x => rooms.Contains(x.Id))
                .Select(x => new { x.Id, x.UserId, x.ProjectId }).ToList())
                foreach (var t in turns.Where(t => t.RoomId == r.Id))
                    active.Add((senders.GetValueOrDefault(t.ParentId) ?? r.UserId, r.ProjectId, r.Id));
        }
        var contacts = new List<BotContact>();
        var presence = feed.PresenceSnapshot();
        var activities = feed.StaffActivities();
        var sessions = active.ToLookup(x => x.User);
        foreach (var u in users)
        {
            if (u.Role == "customer")
            {
                if (ids.Count == 0) continue;
                var customerState = presence.GetValueOrDefault(u.Id);
                contacts.Add(new(u.Id, Display(u), customerState != TeamEvents.State.Offline, ids.ToArray(), [], 0,
                    customerState == TeamEvents.State.Idle, true));
                continue;
            }
            var admin = string.Equals(u.Role, "admin", StringComparison.OrdinalIgnoreCase);
            var common = admin ? ids.ToArray() : grants?[u.Id].Distinct().ToArray() ?? [];
            // Colleagues are visible across projects. Only shared projects expose names and counts.
            var runningHere = sessions[u.Id].Where(x => common.Contains(x.Project)).ToArray();
            var state = presence.GetValueOrDefault(u.Id);
            contacts.Add(new(u.Id, Display(u), state != TeamEvents.State.Offline,
                common, runningHere.Select(x => projects[x.Project]).Distinct().ToArray(), runningHere.Distinct().Count(),
                state == TeamEvents.State.Idle, Activity: activities.GetValueOrDefault(u.Id), Admin: admin,
                OtherWork: sessions[u.Id].Any(x => !common.Contains(x.Project))));
        }
        var names = contacts.ToDictionary(c => c.Id, c => c.Name);
        return new(contacts.OrderByDescending(x => x.Online).ThenBy(x => x.Idle).ThenBy(x => x.Name).ToArray(),
            includeRooms ? VisibleRooms(user, ids, true).Select(x => VisibleRoom(x, user.Id, names)).ToArray() : [],
            projects.Select(p => new BotProject(p.Key, p.Value)).ToArray());
    }
}
