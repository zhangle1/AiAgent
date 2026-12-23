using System.Text.Json;
using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Auth;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Entities.CodeRepository;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.Bots;

public sealed partial class BotService
{
    // A customer can participate by invitation. It never grants access to the underlying project.
    private bool CanParticipate(AuthenticatedUser user, long project) => user.IsCustomer || access.CanAccess(user, project);

    private AiBotRoom[] CustomerRooms(AuthenticatedUser user)
    {
        var key = JsonSerializer.Serialize(user.Id) + ":";
        var rooms = db.Queryable<AiBotRoom>().Where(r => r.Template == "group" && r.UserId != user.Id &&
            r.Participants != null && r.Participants.Contains(key)).OrderByDescending(r => r.UpdatedAt)
            .ToList().Where(r => Floor(r, user.Id) != long.MaxValue).ToArray();
        if (rooms.Length == 0) return [];
        var projects = rooms.Select(r => r.ProjectId).Distinct().ToArray();
        var available = db.Queryable<AiCodeProject>().Where(p => projects.Contains(p.Id) && !p.IsDeleted)
            .Select(p => p.Id).ToList().ToHashSet();
        var owners = rooms.Select(r => r.UserId).Distinct().ToArray();
        var active = db.Queryable<AiUser>().Where(u => owners.Contains(u.Id) && !u.IsDisabled)
            .Select(u => new { u.Id, u.Role }).ToList().ToDictionary(u => u.Id, u => u.Role);
        var grants = db.Queryable<AiUserCodeProject>().Where(p => owners.Contains(p.UserId) && projects.Contains(p.CodeProjectId))
            .ToList().ToLookup(p => p.UserId, p => p.CodeProjectId);
        return rooms.Where(r => active.TryGetValue(r.UserId, out var role) && role != "customer" &&
            (IsPersonalDirect(r) || available.Contains(r.ProjectId) && (role == "admin" || grants[r.UserId].Contains(r.ProjectId)))).ToArray();
    }

    private static BotSummary CustomerSummary(BotSummary room) => room with
    {
        ProjectId = 0, IsOwner = false, Model = "", Effort = null, Computer = "", AutoMemory = false,
        PatrolHours = 0, InactiveDays = 0
    };

    private BotDirectory CustomerDirectory(AuthenticatedUser user, bool includeRooms)
    {
        var rooms = CustomerRooms(user);
        if (rooms.Length == 0)
        {
            feed.WatchContacts(user.Id, []);
            return new([], [], []);
        }
        var peers = rooms.SelectMany(r => AudienceIds(r)).Where(id => id != user.Id).Distinct().ToArray();
        var accounts = db.Queryable<AiUser>().Where(u => peers.Contains(u.Id) && !u.IsDisabled)
            .Select(u => new AiUser { Id = u.Id, Alias = u.Alias, Username = u.Username, Role = u.Role }).ToList();
        var names = accounts.ToDictionary(u => u.Id, Display);
        feed.WatchContacts(user.Id, accounts.Where(u => u.Role != "customer").Select(u => u.Id));
        var presence = feed.PresenceSnapshot();
        var contacts = accounts.Where(u => u.Role != "customer").Select(u =>
        {
            var state = presence.GetValueOrDefault(u.Id);
            return new BotContact(u.Id, names[u.Id], state != TeamEvents.State.Offline, [], [], 0, state == TeamEvents.State.Idle);
        }).OrderByDescending(c => c.Online).ThenBy(c => c.Idle).ThenBy(c => c.Name).ToArray();
        return new(contacts, includeRooms ? rooms.Select(r => CustomerSummary(VisibleRoom(r, user.Id, names))).ToArray() : [], []);
    }

    private BotSummary CustomerDirect(AuthenticatedUser customer, string peerId)
    {
        var peer = Account(peerId);
        Require(!peer.IsCustomer, "请选择共同群聊中的联系人。", 403);
        var common = CustomerRooms(customer).Where(r => AudienceIds(r).Contains(peerId) &&
            (IsPersonalDirect(r) || access.CanAccess(peer, r.ProjectId))).ToArray();
        var existing = common.FirstOrDefault(r => People(r).Direct);
        if (existing != null) return CustomerSummary(VisibleRoom(existing, customer.Id));
        Require(common.Length > 0, "没有共同群聊。", 403);
        var direct = Direct(peer, new(0, customer.Id));
        return CustomerSummary(VisibleRoom(Room(customer, direct.Id), customer.Id));
    }
}
