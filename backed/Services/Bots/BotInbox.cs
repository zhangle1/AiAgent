using System.Text.Encodings.Web;
using System.Text.Json;
using AiAgent.Backend.Dtos.Bots;
using AiAgent.Backend.Entities.Bots;
using AiAgent.Backend.Services.Auth;

namespace AiAgent.Backend.Services.Bots;

public sealed partial class BotService
{
    private readonly TeamEvents feed = events ?? new();
    private sealed record Receipt(long Version, DateTime At, string Preview, bool Unread);
    private static readonly JsonSerializerOptions InboxJson = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    private static Dictionary<string, Receipt> Receipts(AiBotRoom room) => room.Inbox == null
        ? [] : JsonSerializer.Deserialize<Dictionary<string, Receipt>>(room.Inbox)!;

    private static HashSet<string> AudienceIds(AiBotRoom room) => People(room).Joined.Keys.Append(room.UserId).ToHashSet();

    private void Changed(AiBotRoom room, IEnumerable<string>? previous = null)
    {
        if (room.Template != "group") return;
        var users = AudienceIds(room);
        if (previous != null) users.UnionWith(previous);
        feed.Notify("room", room.Id, users);
    }

    private static BotSummary WithReceipt(AiBotRoom room, BotSummary summary, string viewer)
    {
        if (room.Template != "group" || !Receipts(room).TryGetValue(viewer, out var head)) return summary;
        return summary with { Preview = head.Preview, UpdatedAt = Utc(head.At), Unread = head.Unread, Version = head.Version };
    }

    // A slow reply can complete after a new invitation. It must not change that person's preview or dot.
    private void PublishPreview(AiBotRoom room, string body, long post, string? sender)
    {
        var preview = Short(body, 120);
        var now = DateTime.UtcNow;
        if (room.Template == "group")
        {
            var receipts = Receipts(room);
            var audience = People(room).Joined;
            audience[room.UserId] = 0;
            foreach (var (id, floor) in audience)
            {
                if (post <= floor) continue;
                var last = receipts.GetValueOrDefault(id);
                var version = Math.Max(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), (last?.Version ?? 0) + 1);
                receipts[id] = new(version, now, preview, sender != id || last?.Unread == true);
            }
            room.Inbox = JsonSerializer.Serialize(receipts, InboxJson);
        }
        var inbox = room.Inbox;
        db.Updateable<AiBotRoom>().SetColumns(x => new AiBotRoom { Preview = preview, UpdatedAt = now, Inbox = inbox })
            .Where(x => x.Id == room.Id).ExecuteCommand();
    }

    public bool MarkRead(AuthenticatedUser user, string id, BotRead input)
    {
        lock (gate)
        {
            var room = Room(user, id);
            var receipts = Receipts(room);
            if (!receipts.TryGetValue(user.Id, out var head) || head.Version != input.Version) return false;
            if (!head.Unread) return true;
            receipts[user.Id] = head with { Unread = false };
            room.Inbox = JsonSerializer.Serialize(receipts, InboxJson);
            db.Updateable(room).UpdateColumns(x => new { x.Inbox }).ExecuteCommand();
            feed.Notify("read", id, new HashSet<string> { user.Id }, head.Version);
            return true;
        }
    }

    public TeamEvents.Subscription Subscribe(AuthenticatedUser user)
    {
        return feed.Subscribe(user.Id, access.GetAccessibleProjectIds(user), user.IsCustomer);
    }

    public BotSummary? EventRoom(AuthenticatedUser user, string id)
    {
        try
        {
            var summary = VisibleRoom(Room(user, id), user.Id);
            return user.IsCustomer ? CustomerSummary(summary) : summary;
        }
        catch (BotError) { return null; }
    }

    internal bool SameProjects(TeamEvents.Subscription subscription, AuthenticatedUser user) =>
        subscription.Projects.SetEquals(access.GetAccessibleProjectIds(user));

    public BotSummary[] Inbox(AuthenticatedUser user)
    {
        if (user.IsCustomer) return CustomerDirectory(user, true).Rooms;
        var allowed = access.GetAccessibleProjectIds(user);
        var projects = allowed.Count == 0 ? new List<long>() : db.Queryable<AiAgent.Backend.Entities.CodeRepository.AiCodeProject>()
            .Where(x => allowed.Contains(x.Id) && !x.IsDeleted).Select(x => x.Id).ToList();
        var rooms = VisibleRooms(user, projects, true);
        var peers = rooms.Where(r => People(r).Direct).Select(r => r.UserId == user.Id
            ? People(r).Joined.Keys.Single() : r.UserId).Distinct().ToArray();
        var names = new Dictionary<string, string>();
        if (peers.Length > 0)
            names = db.Queryable<AiAgent.Backend.Entities.Auth.AiUser>().Where(u => peers.Contains(u.Id) && !u.IsDisabled)
                .Select(u => new { u.Id, u.Alias, u.Username }).ToList()
                .ToDictionary(u => u.Id, u => string.IsNullOrWhiteSpace(u.Alias) ? u.Username : u.Alias);
        return rooms.Select(x => VisibleRoom(x, user.Id, names)).ToArray();
    }
}
