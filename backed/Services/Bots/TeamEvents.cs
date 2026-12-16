using System.Collections.Concurrent;
using System.Threading.Channels;

namespace AiAgent.Backend.Services.Bots;

// Single-host fan-out. DB state is authoritative. No worker waits for a browser or queues message bodies.
public sealed class TeamEvents
{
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
            if (!owner.Online(User)) owner.Presence(this);
        }
    }

    public Subscription Subscribe(string user, IEnumerable<long> projects)
    {
        var connection = new Subscription(this, user, projects.ToHashSet());
        var wasOnline = Online(user);
        clients.TryAdd(connection, 0);
        if (!wasOnline) Presence(connection);
        return connection;
    }

    public HashSet<string> OnlineUsers() => clients.Select(pair => pair.Key.User).ToHashSet();
    public bool Online(string user) => clients.Any(pair => pair.Key.User == user);

    private void Presence(Subscription source)
    {
        foreach (var (client, _) in clients)
            if (client.User != source.User && client.Projects.Overlaps(source.Projects))
                client.Push(new("activity"));
    }

    public void Activity(long? project)
    {
        if (project == null) return;
        foreach (var (client, _) in clients)
            if (client.Projects.Contains(project.Value)) client.Push(new("activity"));
    }

    public void Notify(string kind, string room, IReadOnlySet<string> recipients, long version = 0)
    {
        foreach (var (client, _) in clients)
            if (recipients.Contains(client.User)) client.Push(new(kind, room, version));
    }
}
