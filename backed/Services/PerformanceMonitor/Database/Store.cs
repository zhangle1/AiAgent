using System.IO.Compression;
using System.Text.Json;
using SqlSugar;
using Microsoft.Data.Sqlite;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public sealed partial class Store : IStore
{
    readonly SqlSugarClient db;
    readonly object gate = new();
    static string Json<T>(T data) => JsonSerializer.Serialize(data);
    static T Read<T>(string json) => JsonSerializer.Deserialize<T>(json)!;
    internal static byte[] Pack(Frame frame)
    {
        using var buffer = new MemoryStream();
        using (var zip = new BrotliStream(buffer, CompressionLevel.Fastest))
            JsonSerializer.Serialize(zip, frame);
        return buffer.ToArray();
    }

    readonly bool sql;
    string Prefix => sql ? "dbo.gm_" : "";
    public static Store SqlServer(string connection) => new(connection, true);
    Store(string connection, bool useServer)
    {
        sql = useServer;
        db = new SqlSugarClient(new ConnectionConfig { DbType = DbType.SqlServer, ConnectionString = connection, IsAutoCloseConnection = true });
        using var stream = typeof(Store).Assembly.GetManifestResourceStream("Guanmai.Schema")!;
        using var reader = new StreamReader(stream);
        db.Ado.ExecuteCommand(reader.ReadToEnd());
    }

    public Store(string path)
    {
        var connection = new SqliteConnectionStringBuilder { DataSource = path, Pooling = false };
        db = new SqlSugarClient(new ConnectionConfig { DbType = DbType.Sqlite, ConnectionString = connection.ToString(), IsAutoCloseConnection = false });
        db.Ado.ExecuteCommand("""
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=NORMAL;
            CREATE TABLE IF NOT EXISTS users(login TEXT PRIMARY KEY,password_hash TEXT NOT NULL,user_role TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS settings(setting_key TEXT PRIMARY KEY,val INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS preferences(setting_key TEXT PRIMARY KEY,val TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS targets(id TEXT PRIMARY KEY, config TEXT, secret TEXT);
            CREATE TABLE IF NOT EXISTS samples(id TEXT, t INTEGER, summary TEXT, payload BLOB, PRIMARY KEY(id,t));
            CREATE TABLE IF NOT EXISTS hosts(id TEXT, t INTEGER, received INTEGER, payload TEXT, PRIMARY KEY(id,t));
            CREATE TABLE IF NOT EXISTS incidents(id TEXT, k TEXT, start INTEGER, ended INTEGER, payload TEXT, PRIMARY KEY(id,k,start));
            CREATE INDEX IF NOT EXISTS recent ON incidents(id,ended);
            CREATE TABLE IF NOT EXISTS logs(digest TEXT PRIMARY KEY, source TEXT, t INTEGER, payload TEXT);
            CREATE INDEX IF NOT EXISTS logs_by_source ON logs(source,t);
            CREATE TABLE IF NOT EXISTS audit(t INTEGER, action TEXT, ip TEXT);
            CREATE TABLE IF NOT EXISTS minutes(id TEXT, t INTEGER, active INTEGER, slow INTEGER,
                blocked INTEGER, longest INTEGER, samples INTEGER, gaps INTEGER, PRIMARY KEY(id,t));
            """);
    }

    public void Dispose() => db.Dispose();
    public void Audit(string action, string ip)
    {
        lock (gate) db.Ado.ExecuteCommand($"INSERT INTO {Prefix}audit VALUES(@at,@action,@ip)", new { at = Sampler.Now, action, ip });
    }
    public void Add(Target t, string secret)
    {
        lock (gate) db.Ado.ExecuteCommand($"INSERT INTO {Prefix}targets VALUES(@Id,@config,@secret)", new { t.Id, config = Json(t), secret });
    }
    public bool Update(Target t, string secret)
    {
        lock (gate) return db.Ado.ExecuteCommand($"UPDATE {Prefix}targets SET config=@config,secret=@secret WHERE id=@Id",
            new { t.Id, config = Json(t), secret }) == 1;
    }
    public void Remove(string id)
    {
        lock (gate) db.Ado.ExecuteCommand($"DELETE FROM {Prefix}targets WHERE id=@id", new { id });
    }
    public Target[] Targets()
    {
        lock (gate) return db.Ado.SqlQuery<string>($"SELECT config FROM {Prefix}targets ORDER BY id").Select(Read<Target>).ToArray();
    }
    public string Secret(string id)
    {
        lock (gate) return db.Ado.GetString($"SELECT secret FROM {Prefix}targets WHERE id=@id", new { id });
    }

    public void SaveHost(HostSample host)
    {
        lock (gate) db.Ado.ExecuteCommand(sql ? """
            INSERT INTO dbo.gm_hosts SELECT @HostId,@At,@received,@payload
            WHERE NOT EXISTS (SELECT 1 FROM dbo.gm_hosts WITH(UPDLOCK,HOLDLOCK) WHERE id=@HostId AND t=@At)
            """ : "INSERT OR IGNORE INTO hosts VALUES(@HostId,@At,@received,@payload)",
            new { host.HostId, host.At, received = Sampler.Now, payload = Json(host) });
    }
    public HostSample[] Hosts(long now)
    {
        lock (gate) return db.Ado.SqlQuery<string>($"""
            SELECT payload FROM {Prefix}hosts h WHERE t>=@since AND id<>'demo-host' AND
                t=(SELECT MAX(t) FROM {Prefix}hosts x WHERE x.id=h.id)
            """, new { since = now - 60 }).Select(Read<HostSample>).ToArray();
    }

    public record Minute(long At, int Active, int Slow, int Blocked, int Longest, int Samples, int Gaps);
    public Minute[] Minutes(string id, long end)
    {
        lock (gate) return db.Ado.SqlQuery<string>(sql ? """
            SELECT CONCAT('[',t,',',active,',',slow,',',blocked,',',longest,',',samples,',',gaps,']')
            FROM dbo.gm_minutes WHERE id=@id AND t BETWEEN @start AND @end ORDER BY t
            """ : """
            SELECT json_array(t,active,slow,blocked,longest,samples,gaps)
            FROM minutes WHERE id=@id AND t BETWEEN @start AND @end ORDER BY t
            """, new { id, start = end - 86400, end }).Select(Read<long[]>)
            .Select(r => new Minute(r[0], (int)r[1], (int)r[2], (int)r[3], (int)r[4], (int)r[5], (int)r[6])).ToArray();
    }

    public void Append(Target target, Frame frame, HostSample? host = null)
    {
        var id = target.Id;
        lock (gate)
        {
            db.Ado.BeginTran();
            try
            {
                var old = db.Ado.SqlQuery<string>($"SELECT payload FROM {Prefix}incidents WHERE id=@id AND ended IS NULL", new { id }).Select(Read<Incident>);
                var incidents = Diagnosis.Advance(old, frame, target.Warn).ToArray();
                var data = Pack(frame with { OpenEvents = incidents.Where(i => i.End == null).ToArray() });
                foreach (var i in incidents)
                    db.Ado.ExecuteCommand(sql ? """
                        UPDATE dbo.gm_incidents SET ended=@End,payload=@payload WHERE id=@id AND k=@Key AND [start]=@Start;
                        IF @@ROWCOUNT=0 INSERT INTO dbo.gm_incidents VALUES(@id,@Key,@Start,@End,@payload);
                        """ : "INSERT OR REPLACE INTO incidents VALUES(@id,@Key,@Start,@End,@payload)",
                        new { id, i.Key, i.Start, i.End, payload = Json(i) });
                var point = frame.Summarize(target.Warn);
                db.Ado.ExecuteCommand($"INSERT INTO {Prefix}samples VALUES(@id,@At,@summary,@data)",
                    new { id, frame.At, summary = Json(point), data });
                db.Ado.ExecuteCommand(sql ? """
                    UPDATE dbo.gm_minutes SET active=IIF(active>@Active,active,@Active),slow=IIF(slow>@Slow,slow,@Slow),
                        blocked=IIF(blocked>@Blocked,blocked,@Blocked),longest=IIF(longest>@Longest,longest,@Longest),
                        samples=samples+1,gaps=gaps+@gap WHERE id=@id AND t=@minute;
                    IF @@ROWCOUNT=0 INSERT INTO dbo.gm_minutes VALUES(@id,@minute,@Active,@Slow,@Blocked,@Longest,1,@gap);
                    """ : """
                    INSERT INTO minutes VALUES(@id,@minute,@Active,@Slow,@Blocked,@Longest,1,@gap)
                    ON CONFLICT(id,t) DO UPDATE SET active=MAX(active,excluded.active),
                        slow=MAX(slow,excluded.slow), blocked=MAX(blocked,excluded.blocked),
                        longest=MAX(longest,excluded.longest), samples=samples+1, gaps=gaps+excluded.gaps
                    """, new
                {
                    id,
                    minute = point.At / 60 * 60,
                    point.Active,
                    point.Slow,
                    point.Blocked,
                    point.Longest,
                    gap = point.Error == null ? 0 : 1
                });
                if (host != null) SaveHost(host);
                db.Ado.CommitTran();
            }
            catch { db.Ado.RollbackTran(); throw; }
        }
    }

    public Frame? Snapshot(string id, long end)
    {
        lock (gate)
        {
            var bytes = db.Ado.GetScalar(sql ? "SELECT TOP 1 payload FROM dbo.gm_samples WHERE id=@id AND t<=@end ORDER BY t DESC" : "SELECT payload FROM samples WHERE id=@id AND t<=@end ORDER BY t DESC LIMIT 1", new { id, end }) as byte[];
            if (bytes == null) return null;
            using var zip = new BrotliStream(new MemoryStream(bytes), CompressionMode.Decompress);
            return JsonSerializer.Deserialize<Frame>(zip);
        }
    }

    public record Window(Point[] Points, Frame? Frame, HostSample? Host, Incident[] Events);
    public Window Query(Target target, long end, int minutes)
    {
        var start = end - minutes * 60;
        lock (gate)
        {
            var args = new { id = target.Id, start, end };
            var points = db.Ado.SqlQuery<string>($"SELECT summary FROM {Prefix}samples WHERE id=@id AND t BETWEEN @start AND @end ORDER BY t", args)
                .Select(Read<Point>).ToArray();
            var hosts = db.Ado.SqlQuery<string>($"SELECT payload FROM {Prefix}hosts WHERE id=@host AND t BETWEEN @from AND @end ORDER BY t",
                new { host = target.HostId, from = start - 10, end }).Select(Read<HostSample>).ToArray();
            var host = LinkHosts(points, hosts);
            var frame = points.Length == 0 ? null : Snapshot(target.Id, end);
            var closed = db.Ado.SqlQuery<string>(sql ? "SELECT TOP 200 payload FROM dbo.gm_incidents WHERE id=@id AND ended BETWEEN @start AND @end ORDER BY ended DESC" : """
                SELECT payload FROM incidents WHERE id=@id AND ended BETWEEN @start AND @end
                ORDER BY ended DESC LIMIT 200
                """, args).Select(Read<Incident>);
            var events = (frame?.OpenEvents ?? []).Concat(closed).OrderByDescending(i => i.Start).ToArray();
            return new Window(points, frame == null ? null : frame with { OpenEvents = null }, host, events);
        }
    }
    internal static HostSample? LinkHosts(Point[] points, HostSample[] hosts)
    {
        var index = 0;
        HostSample? host = null;
        for (int j = 0; j < points.Length; j++)
        {
            var p = points[j];
            while (index < hosts.Length && hosts[index].At <= p.At) host = hosts[index++];
            if (host == null || p.At - host.At > 10) { host = null; continue; }
            points[j] = p with { Cpu = host.Cpu, AvailableGb = host.AvailableGb, DiskMs = host.DiskMs, Tx = host.Tx, Rx = host.Rx };
        }
        return host;
    }
    public void Clean(long before)
    {
        lock (gate) db.Ado.ExecuteCommand($"""
            DELETE FROM {Prefix}logs WHERE t < @before-83*86400;
            DELETE FROM {Prefix}samples WHERE t < @before;
            DELETE FROM {Prefix}hosts WHERE t < @before AND received < @before;
            DELETE FROM {Prefix}incidents WHERE ended < @before OR id NOT IN (SELECT id FROM {Prefix}targets);
            DELETE FROM {Prefix}minutes WHERE t < @before-393*86400;
            DELETE FROM {Prefix}audit WHERE t < @before-83*86400;
            """, new { before });
    }
}
