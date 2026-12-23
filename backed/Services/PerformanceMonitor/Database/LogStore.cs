using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public sealed partial class Store
{
    public int Import(LogBatch batch)
    {
        var logs = batch.Logs.Select(l =>
        {
            var payload = Json(l);
            var digest = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(payload)));
            return new { digest, l.Source, l.At, payload };
        }).DistinctBy(l => l.digest).ToArray();
        var received = Sampler.Now;
        var hosts = batch.Hosts.DistinctBy(h => (h.HostId, h.At)).Select(h => new { h.HostId, h.At, received, payload = Json(h) }).ToArray();
        lock (gate)
        {
            int added = 0;
            db.Ado.BeginTran();
            try
            {
                if (sql)
                {
                    // Keep the server round trips bounded for offline uploads.
                    foreach (var chunk in logs.Chunk(200))
                        added += db.Ado.ExecuteCommand("""
                          INSERT INTO dbo.gm_logs SELECT l.digest,l.Source,l.At,l.payload
                          FROM OPENJSON(@batch) WITH(digest char(64),Source nvarchar(64),[At] bigint,payload nvarchar(max)) l
                          WHERE NOT EXISTS(SELECT 1 FROM dbo.gm_logs WITH (UPDLOCK,HOLDLOCK) WHERE digest=l.digest)
                          """, new { batch = Json(chunk) });
                    foreach (var chunk in hosts.Chunk(100))
                        added += db.Ado.ExecuteCommand("""
                          INSERT INTO dbo.gm_hosts SELECT h.HostId,h.At,h.received,h.payload
                          FROM OPENJSON(@batch) WITH(HostId nvarchar(64),[At] bigint,received bigint,payload nvarchar(max)) h
                          WHERE NOT EXISTS(SELECT 1 FROM dbo.gm_hosts WITH (UPDLOCK,HOLDLOCK) WHERE id=h.HostId AND t=h.At)
                          """, new { batch = Json(chunk) });
                }
                else
                {
                    foreach (var l in logs)
                        added += db.Ado.ExecuteCommand("INSERT OR IGNORE INTO logs VALUES(@digest,@Source,@At,@payload)", l);
                    foreach (var h in hosts)
                        added += db.Ado.ExecuteCommand("INSERT OR IGNORE INTO hosts VALUES(@HostId,@At,@received,@payload)", h);
                }
                db.Ado.CommitTran();
                return added;
            }
            catch { db.Ado.RollbackTran(); throw; }
        }
    }

    public List<SourceInfo> Sources(bool hosts)
    {
        var table = hosts ? "hosts" : "logs";
        var field = hosts ? "id" : "source";
        var result = new List<SourceInfo>();
        lock (gate)
        {
            using var r = db.Ado.GetDataReader($"SELECT {field},MIN(t),MAX(t) FROM {Prefix}{table} GROUP BY {field} ORDER BY MAX(t) DESC");
            while (r.Read()) result.Add(new(r.GetString(0), Convert.ToInt64(r[1]), Convert.ToInt64(r[2])));
        }
        return result;
    }

    public LogEntry[] Logs(string source, long start, long end)
    {
        lock (gate)
        {
            var items = db.Ado.SqlQuery<string>($"""
                SELECT {(sql ? "TOP 20001" : "")} payload FROM {Prefix}logs
                WHERE source=@source AND t BETWEEN @start AND @end ORDER BY t,digest {(sql ? "" : "LIMIT 20001")}
                """, new { source, start, end });
            if (items.Count > 20000) throw new InvalidDataException("超过 20000 条日志，请缩短区间。");
            return items.Select(Read<LogEntry>).ToArray();
        }
    }

    public HostSample[] HostHistory(string id, long start, long end)
    {
        lock (gate)
        {
            var result = new List<HostSample>();
            long size = 0;
            using var reader = db.Ado.GetDataReader($"SELECT payload FROM {Prefix}hosts WHERE id=@id AND t BETWEEN @start AND @end ORDER BY t", new { id, start, end });
            while (reader.Read())
            {
                var payload = reader.GetString(0);
                size += payload.Length;
                if (size > 48_000_000) throw new InvalidDataException("主机明细超过单次容量，请缩短区间。");
                result.Add(Read<HostSample>(payload));
            }
            return result.ToArray();
        }
    }

    public void VisitFrames(string id, long start, long end, Action<Frame> visit, CancellationToken ct)
    {
        // Release the storage lock between pages so a long export does not starve sampling.
        while (start <= end)
        {
            var page = new List<(long Time, byte[] Bytes)>();
            lock (gate)
            {
                using var reader = db.Ado.GetDataReader($"""
                    SELECT {(sql ? "TOP 240" : "")} t,payload FROM {Prefix}samples
                    WHERE id=@id AND t BETWEEN @start AND @end ORDER BY t {(sql ? "" : "LIMIT 240")}
                    """, new { id, start, end });
                while (reader.Read()) page.Add((Convert.ToInt64(reader[0]), (byte[])reader[1]));
            }
            foreach (var item in page)
            {
                ct.ThrowIfCancellationRequested();
                using var zip = new BrotliStream(new MemoryStream(item.Bytes), CompressionMode.Decompress);
                visit(JsonSerializer.Deserialize<Frame>(zip)!);
            }
            if (page.Count < 240) break;
            start = page[^1].Time + 1;
        }
    }
}
