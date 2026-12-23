using System.Collections.Concurrent;
using System.Threading.Channels;

namespace AiAgent.Backend.Services.Bots;

// Single-host fan-out. DB state is authoritative. No worker waits for a browser or queues message bodies.
public sealed class TeamEvents(TimeProvider? clock = null)
{
    private readonly TimeProvider time = clock ?? TimeProvider.System;
    private readonly object presenceGate = new();
    private readonly Dictionary<string, Presence> people = new();
    private static readonly TimeSpan IdleAfter = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan HeartbeatTimeout = TimeSpan.FromMinutes(2);
    internal enum State { Offline, Active, Idle }
    private sealed class Presence
    {
        internal string? Activity;
        internal bool Customer;
        internal int Streams;
        internal DateTimeOffset LastBeat, LastAction;
        internal State Published;
        internal State At(DateTimeOffset now) =>
            Streams == 0 && now - LastBeat >= HeartbeatTimeout ? State.Offline :
            now - LastAction >= IdleAfter ? State.Idle : State.Active;
    }

    public sealed record Notice(string Kind, string? Room = null, long Version = 0);
    private readonly ConcurrentDictionary<Subscription, byte> clients = new();
    private readonly ConcurrentDictionary<string, byte> deliveries = new();
    internal IEnumerable<string> RunningDeliveries => deliveries.Keys;

    internal void Delivery(string session, long? project, bool running)
    {
        if (running) deliveries.TryAdd(session, 0);
        else deliveries.TryRemove(session, out _);
        Activity(project);
    }

    public sealed class Subscription(TeamEvents owner, string user, HashSet<long> projects) : IDisposable
    {
        private readonly Channel<Notice> queue = Channel.CreateBounded<Notice>(new BoundedChannelOptions(64)
        {
            SingleReader = true, FullMode = BoundedChannelFullMode.Wait
        });
        internal readonly string User = user;
        internal readonly HashSet<long> Projects = projects;
        internal HashSet<string>? CustomerContacts;
        internal void Push(Notice notice)
        {
            // Slow consumers reconnect and reconcile a fresh snapshot rather than silently missing unread state.
            if (!queue.Writer.TryWrite(notice)) queue.Writer.TryComplete();
        }
        public ChannelReader<Notice> Reader => queue.Reader;
        public void Dispose()
        {
            if (!owner.clients.TryRemove(this, out _)) return;
            queue.Writer.TryComplete();
            owner.Disconnected(User);
        }
    }

    public Subscription Subscribe(string user, IEnumerable<long> projects, bool customer = false)
    {
        var connection = new Subscription(this, user, projects.ToHashSet());
        lock (presenceGate)
        {
            var now = time.GetUtcNow();
            if (!people.TryGetValue(user, out var person))
                people[user] = person = new() { LastAction = now };
            person.Customer = customer;
            if (customer) connection.CustomerContacts = [];
            person.Streams++;
            clients.TryAdd(connection, 0);
            PublishChange(user, person, now);
        }
        return connection;
    }

    private void Disconnected(string user)
    {
        lock (presenceGate)
        {
            var person = people[user];
            person.Streams--;
            PublishChange(user, person, time.GetUtcNow());
        }
    }

    internal void WatchContacts(string user, IEnumerable<string> contacts)
    {
        var allowed = contacts.ToHashSet();
        lock (presenceGate)
            foreach (var client in clients.Keys)
                if (client.User == user && client.CustomerContacts != null) client.CustomerContacts = allowed;
    }

    internal void Heartbeat(string user, int idleSeconds, string? activity, bool customer = false)
    {
        lock (presenceGate)
        {
            var now = time.GetUtcNow();
            if (!people.TryGetValue(user, out var person))
                people[user] = person = new();
            var previous = person.Activity;
            person.Customer = customer;
            if (customer) person.Activity = null;
            // An idle tab must not overwrite a more recent action in another tab.
            var action = now.AddSeconds(-Math.Clamp(idleSeconds, 0, 86400));
            if (person.LastBeat == default || action >= person.LastAction)
            {
                person.LastAction = action;
                // Never relay arbitrary user-provided strings, page URLs or titles.
                person.Activity = customer ? null : activity switch
                {
                    "team" => "团队聊天", "chat" => "项目聊天", "knowledge" => "知识库",
                    "tasks" => "任务中心", "settings" => "设置", "canvas" => "工作画布",
                    "repository" => "仓库维护", "prototype" => "原型设计", "deliveries" => "交付记录",
                    "templates" => "提示词模板", "feedback" => "反馈", "changes" => "变更地图",
                    _ => null
                };
            }
            person.LastBeat = now;
            PublishChange(user, person, now, previous != person.Activity);
        }
    }

    internal Dictionary<string, State> PresenceSnapshot()
    {
        lock (presenceGate)
        {
            var now = time.GetUtcNow();
            return people.ToDictionary(pair => pair.Key, pair => pair.Value.At(now));
        }
    }

    internal Dictionary<string, string> StaffActivities()
    {
        lock (presenceGate)
        {
            var now = time.GetUtcNow();
            return people.Where(p => !p.Value.Customer && p.Value.Activity != null && p.Value.At(now) == State.Active)
                .ToDictionary(p => p.Key, p => p.Value.Activity!);
        }
    }

    internal void CheckPresence()
    {
        lock (presenceGate)
        {
            var now = time.GetUtcNow();
            foreach (var (user, person) in people.ToArray()) PublishChange(user, person, now);
        }
    }

    private void PublishChange(string user, Presence person, DateTimeOffset now, bool activityChanged = false)
    {
        var state = person.At(now);
        var statusChanged = state != person.Published;
        if (!statusChanged && (!activityChanged || state != State.Active)) return;
        person.Published = state;
        if (state == State.Offline) people.Remove(user);
        foreach (var (client, _) in clients)
        {
            if (client.User == user) continue;
            var visible = client.CustomerContacts is { } allowed
                ? statusChanged && allowed.Contains(user)
                : !person.Customer || client.Projects.Count > 0;
            if (visible) client.Push(new("activity"));
        }
    }

    public void Activity(long? project)
    {
        if (project == null) return;
        foreach (var (client, _) in clients)
            if (client.CustomerContacts == null) client.Push(new("activity"));
    }

    public void Notify(string kind, string room, IReadOnlySet<string> recipients, long version = 0)
    {
        foreach (var (client, _) in clients)
            if (recipients.Contains(client.User)) client.Push(new(kind, room, version));
    }
}
