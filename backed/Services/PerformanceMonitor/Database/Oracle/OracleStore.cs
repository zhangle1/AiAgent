using System.IO.Compression;
using System.Text.Json;
using Oracle.ManagedDataAccess.Client;

namespace AiAgent.Backend.Services.PerformanceMonitor;

// One pooled connection per operation. Oracle 11g has neither OFFSET/FETCH nor JSON functions.
public sealed class OracleStore : IStore
{
    readonly string connection;
    public OracleStore(string connection)
    {
        this.connection = connection;
        using var db = Open();
        using var stream = typeof(Store).Assembly.GetManifestResourceStream("Guanmai.Oracle")!;
        using var reader = new StreamReader(stream);
        var objects = db.Rows("SELECT object_name FROM user_objects WHERE object_type IN ('TABLE','INDEX')", r => r.GetString(0)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var ddl in reader.ReadToEnd().Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries))
        {
            var name = ddl.Split(' ', '(')[2];
            if (!objects.Contains(name)) db.Exec(ddl);
        }
    }
    public void Dispose() { }
    Session Open() => new(connection);
    sealed class Session : IDisposable
    {
        readonly OracleConnection db;
        public Session(string connection) { db = new(connection); db.Open(); }
        public void Dispose() => db.Dispose();
        public OracleTransaction Begin() => db.BeginTransaction();
        OracleCommand Command(string sql, object?[] values)
        {
            var cmd = db.CreateCommand();
            cmd.BindByName = true;
            cmd.CommandText = sql;
            cmd.CommandTimeout = 45;
            for (int i = 0; i < values.Length; i++)
            {
                var type = values[i] switch { string => OracleDbType.Varchar2, byte[] => OracleDbType.Blob, Text => OracleDbType.Clob, _ => OracleDbType.Int64 };
                cmd.Parameters.Add("v" + i, type).Value = values[i] is Text text ? text.Data : values[i] ?? DBNull.Value;
            }
            return cmd;
        }
        public int Exec(string sql, params object?[] args)
        {
            using var cmd = Command(sql, args);
            return cmd.ExecuteNonQuery();
        }
        public int Batch(string sql, IEnumerable<object?[]> rows)
        {
            var total = 0;
            foreach (var chunk in rows.Chunk(100))
            {
                using var cmd = Command(sql, chunk[0]);
                cmd.ArrayBindCount = chunk.Length;
                for (int i = 0; i < cmd.Parameters.Count; i++)
                    cmd.Parameters[i].Value = chunk.Select(row => row[i] is Text text ? text.Data : row[i] ?? DBNull.Value).ToArray();
                total += cmd.ExecuteNonQuery();
            }
            return total;
        }
        public List<T> Rows<T>(string sql, Func<OracleDataReader, T> read, params object?[] args)
        {
            using var cmd = Command(sql, args);
            cmd.InitialLOBFetchSize = sql.Contains("gm_incidents", StringComparison.Ordinal) ? 2048 : 32768;
            cmd.FetchSize = 4 * 1024 * 1024;
            using var r = cmd.ExecuteReader();
            var result = new List<T>();
            while (r.Read()) result.Add(read(r));
            return result;
        }
        public T[] Json<T>(string sql, params object?[] args) => Rows(sql, r => JsonSerializer.Deserialize<T>(r.GetString(0))!, args).ToArray();
    }
    record Text(string Data);
    static Text Json<T>(T x) => new(JsonSerializer.Serialize(x));
    public void Audit(string action, string ip) { using var db = Open(); db.Exec("INSERT INTO gm_audit VALUES(:v0,:v1,:v2)", Sampler.Now, action, ip); }
    public void Add(Target t, string secret) { using var db = Open(); db.Exec("INSERT INTO gm_targets VALUES(:v0,:v1,:v2)", t.Id, Json(t), new Text(secret)); }
    public void Remove(string id) { using var db = Open(); db.Exec("DELETE FROM gm_targets WHERE id=:v0", id); }
    public bool Update(Target t, string secret)
    {
        using var db = Open();
        return db.Exec("UPDATE gm_targets SET config=:v0,secret=:v1 WHERE id=:v2", Json(t), new Text(secret), t.Id) == 1;
    }
    public Target[] Targets() { using var db = Open(); return db.Json<Target>("SELECT config FROM gm_targets ORDER BY id"); }
    public string Secret(string id) { using var db = Open(); return db.Rows("SELECT secret FROM gm_targets WHERE id=:v0", r => r.GetString(0), id).Single(); }
    public Account[] Users() { using var db = Open(); return db.Rows("SELECT login,password_hash,user_role FROM gm_users ORDER BY login", r => new Account(r.GetString(0), r.GetString(1), r.GetString(2))).ToArray(); }
    public void AddUser(Account a) { using var db = Open(); db.Exec("INSERT INTO gm_users VALUES(:v0,:v1,:v2)", a.Login, a.PasswordHash, a.Role); }
    public void ChangePassword(string login, string hash) { using var db = Open(); db.Exec("UPDATE gm_users SET password_hash=:v0 WHERE login=:v1", hash, login); }
    public int SamplingSeconds() { using var db = Open(); return db.Rows("SELECT val FROM gm_settings WHERE setting_key='sampling'", r => r.GetInt32(0)).SingleOrDefault(5); }
    public void SaveInterval(int seconds) { using var db = Open(); db.Exec("""
        MERGE INTO gm_settings USING dual ON (setting_key='sampling')
        WHEN MATCHED THEN UPDATE SET val=:v0 WHEN NOT MATCHED THEN INSERT VALUES('sampling',:v0)
        """, seconds); }

    public string? PlatformName()
    {
        using var db = Open();
        return db.Rows("SELECT val FROM gm_preferences WHERE setting_key='platform_name'", r => r.GetString(0)).SingleOrDefault();
    }
    public void SavePlatformName(string name)
    {
        using var db = Open();
        db.Exec("""
            MERGE INTO gm_preferences USING dual ON (setting_key='platform_name')
            WHEN MATCHED THEN UPDATE SET val=:v0 WHEN NOT MATCHED THEN INSERT VALUES('platform_name',:v0)
            """, name);
    }

    const string HostInsert = "INSERT /*+ IGNORE_ROW_ON_DUPKEY_INDEX(gm_hosts (id,t)) */ INTO gm_hosts VALUES(:v0,:v1,:v2,:v3)";
    public void SaveHost(HostSample host) { using var db = Open(); db.Exec(HostInsert, host.HostId, host.At, Sampler.Now, Json(host)); }
    public HostSample[] Hosts(long now)
    {
        using var db = Open();
        return db.Json<HostSample>("SELECT payload FROM gm_hosts h WHERE t>=:v0 AND id<>'demo-host' AND t=(SELECT MAX(t) FROM gm_hosts x WHERE x.id=h.id)", now - 60);
    }
    public Store.Minute[] Minutes(string id, long end)
    {
        using var db = Open();
        return db.Rows("SELECT t,active,slow,blocked,longest,samples,gaps FROM gm_minutes WHERE id=:v0 AND t BETWEEN :v1 AND :v2 ORDER BY t",
            r => new Store.Minute(r.GetInt64(0), r.GetInt32(1), r.GetInt32(2), r.GetInt32(3), r.GetInt32(4), r.GetInt32(5), r.GetInt32(6)), id, end - 86400, end).ToArray();
    }
    public List<Store.Hour> Hourly(string id, long start, long end, CancellationToken ct)
    {
        using var db = Open();
        return db.Rows("""
            SELECT TRUNC(t/3600)*3600,MAX(active),MAX(slow),MAX(blocked),MAX(longest),
                   SUM(samples-gaps),SUM(gaps),SUM(CASE WHEN samples>gaps THEN 1 ELSE 0 END)
            FROM gm_minutes WHERE id=:v0 AND t>=:v1 AND t<:v2 GROUP BY TRUNC(t/3600) ORDER BY 1
            """, r => { ct.ThrowIfCancellationRequested(); return new Store.Hour(r.GetInt64(0), r.GetInt32(1), r.GetInt32(2), r.GetInt32(3), r.GetInt32(4), r.GetInt32(5), r.GetInt32(6), r.GetInt32(7)); }, id, start, end);
    }
    public void Append(Target target, Frame frame, HostSample? host = null)
    {
        using var db = Open();
        using var tx = db.Begin();
        var id = target.Id;
        var old = db.Json<Incident>("SELECT payload FROM gm_incidents WHERE id=:v0 AND ended IS NULL", id);
        var incidents = Diagnosis.Advance(old, frame, target.Warn).ToArray();
        // Incident JSON fits VARCHAR2. Binding it directly avoids a temporary LOB per row over the network.
        db.Batch("""
            MERGE INTO gm_incidents i USING dual ON (i.id=:v0 AND i.k=:v1 AND i.started=:v2)
            WHEN MATCHED THEN UPDATE SET ended=:v3,payload=:v4
            WHEN NOT MATCHED THEN INSERT VALUES(:v0,:v1,:v2,:v3,:v4)
            """, incidents.Select(i => new object?[] { id, i.Key, i.Start, i.End, JsonSerializer.Serialize(i) }));
        var p = frame.Summarize(target.Warn);
        var data = Store.Pack(frame with { OpenEvents = incidents.Where(i => i.End == null).ToArray() });
        db.Exec("INSERT INTO gm_samples VALUES(:v0,:v1,:v2,:v3)", id, p.At, JsonSerializer.Serialize(p), data);
        db.Exec("""
            MERGE INTO gm_minutes m USING dual ON (m.id=:v0 AND m.t=:v1)
            WHEN MATCHED THEN UPDATE SET active=GREATEST(active,:v2),slow=GREATEST(slow,:v3),blocked=GREATEST(blocked,:v4),
               longest=GREATEST(longest,:v5),samples=samples+1,gaps=gaps+:v6
            WHEN NOT MATCHED THEN INSERT VALUES(:v0,:v1,:v2,:v3,:v4,:v5,1,:v6)
            """, id, p.At / 60 * 60, p.Active, p.Slow, p.Blocked, p.Longest, p.Error == null ? 0 : 1);
        if (host != null) db.Exec(HostInsert, host.HostId, host.At, Sampler.Now, Json(host));
        tx.Commit();
    }
    static Frame Unpack(OracleDataReader r)
    {
        using var stream = new BrotliStream(new MemoryStream((byte[])r[0]), CompressionMode.Decompress);
        return JsonSerializer.Deserialize<Frame>(stream)!;
    }
    static Frame? Latest(Session db, string id, long end) => db.Rows("SELECT payload FROM (SELECT payload FROM gm_samples WHERE id=:v0 AND t<=:v1 ORDER BY t DESC) WHERE ROWNUM=1", Unpack, id, end).SingleOrDefault();
    public Frame? Snapshot(string id, long end) { using var db = Open(); return Latest(db, id, end); }
    public Store.Window Query(Target target, long end, int minutes)
    {
        using var db = Open();
        var start = end - minutes * 60;
        var points = db.Json<Point>("SELECT summary FROM gm_samples WHERE id=:v0 AND t BETWEEN :v1 AND :v2 ORDER BY t", target.Id, start, end);
        var hosts = string.IsNullOrEmpty(target.HostId) ? [] : db.Json<HostSample>("SELECT payload FROM gm_hosts WHERE id=:v0 AND t BETWEEN :v1 AND :v2 ORDER BY t", target.HostId, start - 10, end);
        var host = Store.LinkHosts(points, hosts);
        var frame = points.Length == 0 ? null : Latest(db, target.Id, points[^1].At);
        var closed = db.Json<Incident>("SELECT payload FROM (SELECT payload FROM gm_incidents WHERE id=:v0 AND ended BETWEEN :v1 AND :v2 ORDER BY ended DESC) WHERE ROWNUM<=200", target.Id, start, end);
        return new(points, frame == null ? null : frame with { OpenEvents = null }, host, (frame?.OpenEvents ?? []).Concat(closed).OrderByDescending(i => i.Start).ToArray());
    }
    public void VisitFrames(string id, long start, long end, Action<Frame> visit, CancellationToken ct)
    {
        using var db = Open();
        db.Rows("SELECT payload FROM gm_samples WHERE id=:v0 AND t BETWEEN :v1 AND :v2 ORDER BY t", r =>
        {
            ct.ThrowIfCancellationRequested(); visit(Unpack(r)); return true;
        }, id, start, end);
    }
    public List<SourceInfo> Sources(bool hosts)
    {
        using var db = Open();
        var field = hosts ? "id" : "source";
        var table = hosts ? "gm_hosts" : "gm_logs";
        return db.Rows($"SELECT {field},min(t),max(t) FROM {table} GROUP BY {field} ORDER BY max(t) DESC", r => new SourceInfo(r.GetString(0), r.GetInt64(1), r.GetInt64(2)));
    }
    public LogEntry[] Logs(string source, long start, long end)
    {
        using var db = Open();
        var rows = db.Json<LogEntry>("SELECT payload FROM (SELECT payload FROM gm_logs WHERE source=:v0 AND t BETWEEN :v1 AND :v2 ORDER BY t,digest) WHERE ROWNUM<=20001", source, start, end);
        if (rows.Length > 20000) throw new InvalidDataException("超过 20000 条日志，请缩短区间。");
        return rows;
    }
    public HostSample[] HostHistory(string id, long start, long end)
    {
        using var db = Open();
        long size = 0;
        return db.Rows("SELECT payload FROM gm_hosts WHERE id=:v0 AND t BETWEEN :v1 AND :v2 ORDER BY t", r =>
        {
            var json = r.GetString(0);
            if ((size += json.Length) > 48000000) throw new InvalidDataException("主机明细超过单次容量，请缩短区间。");
            return JsonSerializer.Deserialize<HostSample>(json)!;
        }, id, start, end).ToArray();
    }
    public int Import(LogBatch batch)
    {
        using var db = Open();
        using var tx = db.Begin();
        var now = Sampler.Now;
        int count = db.Batch("INSERT /*+ IGNORE_ROW_ON_DUPKEY_INDEX(gm_logs (digest)) */ INTO gm_logs VALUES(:v0,:v1,:v2,:v3)", batch.Logs.Select(l =>
        {
            var text = Json(l);
            var digest = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(text.Data)));
            return new object?[] { digest, l.Source, l.At, text };
        }));
        count += db.Batch(HostInsert, batch.Hosts.Select(h => new object?[] { h.HostId, h.At, now, Json(h) }));
        tx.Commit();
        return count;
    }
    public void Clean(long before)
    {
        using var db = Open();
        db.Exec("""
            BEGIN
              DELETE FROM gm_logs WHERE t<:v0-83*86400;
              DELETE FROM gm_samples WHERE t<:v0;
              DELETE FROM gm_hosts WHERE t<:v0 AND received<:v0;
              DELETE FROM gm_incidents WHERE ended<:v0 OR id NOT IN (SELECT id FROM gm_targets);
              DELETE FROM gm_minutes WHERE t<:v0-393*86400;
              DELETE FROM gm_audit WHERE t<:v0-83*86400;
            END;
            """, before);
    }
}
