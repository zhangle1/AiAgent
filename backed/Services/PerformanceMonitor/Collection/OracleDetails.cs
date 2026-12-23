using Oracle.ManagedDataAccess.Client;
namespace AiAgent.Backend.Services.PerformanceMonitor;

public static partial class Collectors
{
    public record CursorInfo(string Text, long? Executions, double? AverageMs, double? CpuMs);

    internal static async Task<Dictionary<string, CursorInfo>> OracleSql(OracleConnection db, IEnumerable<string> ids, bool historical, CancellationToken ct, Dictionary<string, string>? cached = null)
    {
        var result = new Dictionary<string, CursorInfo>(StringComparer.Ordinal);
        foreach (var batch in ids.Distinct().Chunk(500))
        {
            await using var cmd = db.CreateCommand();
            cmd.BindByName = true;
            cmd.CommandTimeout = historical ? 20 : 3;
            cmd.InitialLOBFetchSize = historical ? -1 : 8192;
            cmd.FetchSize = 512 * 1024;
            var names = new List<string>();
            foreach (var id in batch)
            {
                string name = "id" + names.Count;
                names.Add(":" + name);
                cmd.Parameters.Add(name, OracleDbType.Varchar2).Value = id;
            }
            var list = string.Join(",", names);
            var known = names.Where((_, i) => cached?.ContainsKey(batch[i]) == true).ToArray();
            var textColumn = known.Length == 0 ? "sql_fulltext" : $"CASE WHEN sql_id IN ({string.Join(",", known)}) THEN NULL ELSE sql_fulltext END";
            var select = historical ? $"SELECT sql_id,sql_text,NULL,NULL,NULL FROM dba_hist_sqltext WHERE dbid=(SELECT dbid FROM v$database) AND sql_id IN ({list})" : $"SELECT sql_id,{textColumn},executions,elapsed_time,cpu_time FROM v$sqlstats WHERE sql_id IN ({list})";
            async Task Fetch(string sql)
            {
                cmd.CommandText = sql;
                await using var r = await cmd.ExecuteReaderAsync(ct);
                while (await r.ReadAsync(ct))
                {
                    string id = r.GetString(0);
                    var text = r.IsDBNull(1) ? cached?.GetValueOrDefault(id) : r.GetString(1);
                    if (text == null) continue;
                    long? n = r.IsDBNull(2) ? null : Convert.ToInt64(r[2]);
                    result.TryAdd(id, new(text, n,
                        n > 0 && !r.IsDBNull(3) ? Convert.ToDouble(r[3]) / 1000 / n : null,
                        r.IsDBNull(4) ? null : Convert.ToDouble(r[4]) / 1000));
                }
            }
            try { await Fetch(select); }
            catch (OracleException ex) when (!historical && ex.Number is 942 or 1031) { }
            if (!historical)
            {
                var missing = names.Where((_, i) => !result.ContainsKey(batch[i])).ToArray();
                // Several thousand children may share a SQL_ID. Limit fallback to one text per parent.
                foreach (var chunk in missing.Chunk(40))
                {
                    cmd.Parameters.Clear();
                    foreach (string name in chunk) cmd.Parameters.Add(name[1..], OracleDbType.Varchar2).Value = batch[int.Parse(name[3..])];
                    await Fetch(string.Join(" UNION ALL ", chunk.Select(name => $"SELECT sql_id,sql_fulltext,NULL,NULL,NULL FROM v$sql WHERE sql_id={name} AND ROWNUM=1")));
                }
            }
        }
        return result;
    }

    static async Task<Frame> EnrichOracle(OracleConnection db, Frame frame, bool details, CancellationToken ct, Frame? prior)
    {
        var warnings = new List<string>();
        var sql = new Dictionary<string, CursorInfo>();
        var process = new Dictionary<(int, long), (long? Cpu, double? Memory)>();
        double? hostCpu = null, total = null, free = null, allocated = null;
        long? cpuAt = null;
        async Task Optional(string name, Func<Task> query)
        {
            if (ct.IsCancellationRequested) { warnings.Add($"{name}未取得"); return; }
            try { await query(); }
            catch (OperationCanceledException) { warnings.Add($"{name}超时"); }
            catch (OracleException e) { warnings.Add($"{name}未取得 ORA-{e.Number:D5}"); }
        }
        await Optional("会话 CPU 和内存", async () =>
        {
            await using var cmd = db.CreateCommand();
            cmd.CommandTimeout = 3;
            cmd.CommandText = """
                SELECT s.sid,s.serial#,m.value,p.pga_used_mem
                FROM v$session s
                LEFT JOIN v$sess_time_model m ON m.sid=s.sid AND m.stat_name='DB CPU'
                LEFT JOIN v$process p ON p.addr=s.paddr
                WHERE s.type='USER'
                """;
            cpuAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                int sid = Convert.ToInt32(r[0]);
                long serial = Convert.ToInt64(r[1]);
                process[(sid, serial)] = (r.IsDBNull(2) ? null : Convert.ToInt64(r[2]) / 1000,
                    r.IsDBNull(3) ? null : Math.Round(Convert.ToDouble(r[3]) / 1048576, 3));
            }
        });
        if (details) await Optional("SQL 原文", async () =>
        {
            var cached = new Dictionary<string, string>();
            foreach (var row in prior?.Rows ?? [])
            {
                if (row.Original && row.SqlId != null) cached[row.SqlId] = row.Sql;
                if (row.PreviousSql != null && row.PreviousId != null) cached[row.PreviousId] = row.PreviousSql;
            }
            sql = await OracleSql(db, frame.Rows.Select(r => r.SqlId ?? r.PreviousId).OfType<string>(), false, ct, cached);
        });
        await Optional("数据库主机", async () =>
        {
            await using var cmd = db.CreateCommand();
            cmd.CommandTimeout = 3;
            cmd.CommandText = """
                SELECT MAX((SELECT MAX(value) FROM v$sysmetric WHERE metric_name='Host CPU Utilization (%)' AND group_id=2)),
                       MAX(CASE WHEN stat_name='PHYSICAL_MEMORY_BYTES' THEN value END),
                       MAX(CASE WHEN stat_name='FREE_MEMORY_BYTES' THEN value END),
                       MAX((SELECT SUM(value) FROM v$sga)+(SELECT SUM(value) FROM v$pgastat WHERE name='total PGA allocated'))
                FROM v$osstat
                """;
            await using var r = await cmd.ExecuteReaderAsync(ct);
            if (await r.ReadAsync(ct))
            {
                if (!r.IsDBNull(0)) hostCpu = Math.Round(Convert.ToDouble(r[0]), 2);
                if (!r.IsDBNull(1)) total = Convert.ToDouble(r[1]) / 1073741824;
                if (!r.IsDBNull(2)) free = Convert.ToDouble(r[2]) / 1073741824;
                if (!r.IsDBNull(3)) allocated = Convert.ToDouble(r[3]) / 1073741824;
            }
        });
        var bySession = process.ToDictionary(k => Hash($"{k.Key.Item1}/{k.Key.Item2}"), k => k.Value);
        var rows = frame.Rows.Select(r =>
        {
            bySession.TryGetValue(r.SessionKey!, out var metrics);
            sql.TryGetValue(r.SqlId ?? "", out var info);
            sql.TryGetValue(r.PreviousId ?? "", out var prev);
            return r with
            {
                Sql = info?.Text ?? r.Sql,
                Original = info != null,
                PreviousSql = prev?.Text,
                Executions = info?.Executions,
                AverageMs = info?.AverageMs,
                SqlCpuMs = info?.CpuMs,
                Cpu = metrics.Cpu,
                MemoryMb = metrics.Memory
            };
        }).ToArray();
        return frame with { Rows = rows, Warning = warnings.Count == 0 ? null : string.Join("，", warnings), HostCpu = hostCpu, HostTotalGb = total, HostFreeGb = free, OracleAllocatedGb = allocated, CpuAtMs = cpuAt };
    }
}
