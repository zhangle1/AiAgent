using System.Data.Common;
using Oracle.ManagedDataAccess.Client;
namespace AiAgent.Backend.Services.PerformanceMonitor;

// Queries are opt-in. Never interpolate user input into Oracle SQL.
public static class OracleHistory
{
    static readonly SemaphoreSlim Gate = new(1, 1);
    public static async Task Read(PeriodAnalysis report, string connection, CancellationToken ct, SqlCatalog? catalog = null)
    {
        if (!await Gate.WaitAsync(0, ct)) throw new InvalidDataException("已有历史查询在执行，请稍后重试。");
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(90));
            await Load(report, connection, timeout.Token, catalog);
        }
        finally { Gate.Release(); }
    }

    static async Task Load(PeriodAnalysis report, string connection, CancellationToken ct, SqlCatalog? catalog)
    {
        await using var db = new OracleConnection(connection);
        await db.OpenAsync(ct);
        var byLabel = report.Buckets.ToDictionary(x => x.Label);
        var f = report.Filter;
        var day = f.Period == "day";
        var grain = f.Period switch { "year" => "MM", "month" => "DD", _ => "HH24" };
        TimeBucket Bucket(DateTime t) => byLabel[f.Label(t)];
        int lo = int.MaxValue, hi = 0;
        async Task Query(string sql, Action<DbDataReader> read)
        {
            await using var cmd = db.CreateCommand();
            cmd.BindByName = true;
            cmd.CommandText = sql;
            cmd.CommandTimeout = 30;
            cmd.FetchSize = 512 * 1024;
            void Bind(string name, OracleDbType type, object value)
            {
                if (sql.Contains(":" + name)) cmd.Parameters.Add(name, type).Value = value;
            }
            Bind("dt0", OracleDbType.Date, report.Start);
            Bind("dt1", OracleDbType.Date, report.End);
            Bind("snaplo", OracleDbType.Int32, lo);
            Bind("snaphi", OracleDbType.Int32, hi);
            Bind("threshold", OracleDbType.Int32, report.Warn);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct)) { ct.ThrowIfCancellationRequested(); read(r); }
        }

        await Query("""
            SELECT TO_CHAR(SYSTIMESTAMP,'TZH:TZM'),MIN(CAST(begin_interval_time AS DATE)),
                   MAX(CAST(end_interval_time AS DATE))
            FROM dba_hist_snapshot WHERE dbid=(SELECT dbid FROM v$database)
            """, r =>
        {
            if (r.GetString(0) != "+08:00") throw new InvalidDataException("当前仅支持数据库服务器时区为 UTC+8 的 AWR 历史。");
            if (!r.IsDBNull(1)) report.Notes.Add($"当前库快照覆盖边界 {r.GetDateTime(1):yyyy-MM-dd HH:mm:ss} 至 {r.GetDateTime(2):yyyy-MM-dd HH:mm:ss}，中间可能有缺口。");
        });
        var hours = new HashSet<DateTime>();
        int skipped = 0, offsets = 0, errors = 0;
        await Query("""
            SELECT snap_id,instance_number,CAST(begin_interval_time AS DATE),CAST(end_interval_time AS DATE),error_count
            FROM dba_hist_snapshot WHERE dbid=(SELECT dbid FROM v$database)
              AND end_interval_time>CAST(:dt0 AS TIMESTAMP) AND begin_interval_time<CAST(:dt1 AS TIMESTAMP)
            ORDER BY snap_id,instance_number
            """, r =>
        {
            var id = Convert.ToInt32(r[0]);
            lo = Math.Min(id, lo); hi = Math.Max(id, hi);
            var a = r.GetDateTime(2); var z = r.GetDateTime(3);
            var mid = a + (z - a) / 2;
            if (mid < report.Start || mid >= report.End) return;
            var hour = mid.Date.AddHours(mid.Hour);
            var bucket = Bucket(hour);
            var valid = Usable(a, z);
            var offset = a < hour.AddMinutes(-5) || z > hour.AddMinutes(65);
            if (!valid) skipped++;
            else
            {
                bucket.Samples++;
                if (hours.Add(hour)) bucket.Covered++;
                if (offset) offsets++;
                if (!r.IsDBNull(4) && Convert.ToInt32(r[4]) > 0) errors++;
            }
            if (day) bucket.Windows.Add($"实例 {r[1]} · #{id} · {a:MM-dd HH:mm:ss} 至 {z:MM-dd HH:mm:ss} · {(!valid ? "已排除" : offset ? "偏移超过 5 分钟" : "纳入")} · 错误 {r[4]}");
        });
        report.Notes.Add($"按快照中点归小时。跨日、非正时长或超过 65 分钟排除 {skipped} 个，偏移超过 5 分钟 {offsets} 个，带错误 {errors} 个。覆盖小时不表示整小时都有数据。");
        if (hi == 0) { report.Notes.Add($"没有相交的历史快照，请更换日期或查询{report.PlatformName}采样。"); return; }
        async Task Optional(string label, string sql, Action<DbDataReader> read)
        {
            try { await Query(sql, read); }
            catch (OracleException e) when (!ct.IsCancellationRequested) { report.Notes.Add($"{label}未完整取得。{DatabaseProbe.Failure(e)}"); }
        }
        await Optional("主机指标", $"""
            SELECT TRUNC(begin_time+(end_time-begin_time)/2,'{grain}'),
                ROUND(SUM(average*num_interval)/NULLIF(SUM(num_interval),0),2),ROUND(MAX(maxval),2)
            FROM dba_hist_sysmetric_summary
            WHERE dbid=(SELECT dbid FROM v$database) AND snap_id BETWEEN :snaplo AND :snaphi
              AND metric_name='Host CPU Utilization (%)'
              AND begin_time+(end_time-begin_time)/2>=:dt0 AND begin_time+(end_time-begin_time)/2<:dt1
              AND end_time>begin_time AND end_time<=TRUNC(begin_time)+1
            GROUP BY TRUNC(begin_time+(end_time-begin_time)/2,'{grain}')
            """, r =>
        {
            var b = Bucket(r.GetDateTime(0));
            b.HostAvg = r.IsDBNull(1) ? null : Convert.ToDecimal(r[1]);
            b.HostPeak = r.IsDBNull(2) ? null : Convert.ToDecimal(r[2]);
        });
        var costs = new List<SqlCost>();
        if (hours.Count > 0) await Optional("SQL 增量", Sql(grain), r =>
        {
            var cost = new SqlCost(r.GetString(1), Convert.ToDecimal(r[2]), Convert.ToDecimal(r[3]), Convert.ToInt64(r[4]), Convert.ToInt64(r[5]),
                r.IsDBNull(6) ? null : Convert.ToDecimal(r[6]), Convert.ToInt32(r[7]), MarkdownReport.Category(r[8].ToString()));
            if (r.IsDBNull(0)) { costs.Add(cost); return; }
            var b = Bucket(r.GetDateTime(0));
            b.SqlCpu = Convert.ToDecimal(r[9]);
            b.Elapsed = Convert.ToDecimal(r[10]);
            if (cost.Cpu > 0) b.Top.Add(cost);
        });
        if (costs.Count > 0) report.Rank(costs);
        if (day) await Optional("前台等待", """
            WITH observed AS (
                SELECT TRUNC(CAST(sample_time AS DATE),'HH24') slot,
                    CASE WHEN session_state='WAITING' AND blocking_session_status='VALID' AND blocking_session>0
                         THEN blocking_session END blocker,
                    CASE WHEN is_sqlid_current='Y' THEN sql_id END victim, event,session_state,wait_class
                FROM dba_hist_active_sess_history
                WHERE dbid=(SELECT dbid FROM v$database) AND snap_id BETWEEN :snaplo AND :snaphi
                  AND sample_time>=CAST(:dt0 AS TIMESTAMP) AND sample_time<CAST(:dt1 AS TIMESTAMP)
                  AND session_type='FOREGROUND' AND NVL(qc_session_id,0)=0
            ), grouped AS (
                SELECT slot,blocker,victim,event,COUNT(blocker) hits,
                    COUNT(CASE WHEN session_state='WAITING' AND wait_class='User I/O' THEN 1 END) io_hits,
                    COUNT(CASE WHEN session_state='WAITING' AND LOWER(event) LIKE '%dblink%' THEN 1 END) link_hits
                FROM observed GROUP BY slot,blocker,victim,event
            ), ranked AS (
                SELECT g.*,SUM(hits) OVER(PARTITION BY slot) blocks,
                    SUM(io_hits) OVER(PARTITION BY slot) ios,SUM(link_hits) OVER(PARTITION BY slot) links,
                    ROW_NUMBER() OVER(PARTITION BY slot ORDER BY hits DESC,blocker,victim,event) rn
                FROM grouped g
            )
            SELECT slot,blocks,ios,links,blocker,victim,event,hits FROM ranked WHERE rn=1
            """, r =>
        {
            var b = Bucket(r.GetDateTime(0));
            b.BlockedSamples = Convert.ToInt32(r[1]);
            b.IoSamples = Convert.ToInt32(r[2]);
            b.LinkSamples = Convert.ToInt32(r[3]);
            if (b.BlockedSamples > 0)
                b.MainBlock = $"阻塞 SID {r[4]} · 受阻 SQL_ID {(r.IsDBNull(5) ? "未知" : r[5])} · {r[6]} · {r[7]} 个样本";
        });
        if (day) await Optional("历史 ASH", Ash, r =>
        {
            int I(int i) => Convert.ToInt32(r[i]);
            var runs = r.IsDBNull(0) ? report.LongestRuns : Bucket(r.GetDateTime(0)).Runs;
            runs.Add(new(r.GetString(1), I(2), I(3), r.GetDateTime(4).ToString("yyyy-MM-dd HH:mm:ss"),
                r.GetDateTime(5).ToString("yyyy-MM-dd HH:mm:ss"), I(6), I(7), I(8), I(9), I(10), r[11].ToString() ?? "", r.IsDBNull(12) ? null : I(12), MarkdownReport.Category(r[13].ToString()), r.IsDBNull(14) ? null : Math.Round(Convert.ToDouble(r[14]) / 1048576, 3), r[13].ToString()));
        });
        else report.Notes.Add("月报和年报按快照汇总 SQL。下钻到单日可查看 ASH 长执行和等待。");
        var ids = report.Ranks.SelectMany(x => x.Rows).Concat(report.Buckets.SelectMany(b => b.Top)).Select(x => x.SqlId)
            .Concat(report.Buckets.SelectMany(b => b.Runs).Concat(report.LongestRuns).Select(r => r.SqlId)).Distinct().ToArray();
        try
        {
            foreach (var id in ids) if (catalog?.Find(f.TargetId, id) is { } text) report.Texts[id] = text;
            foreach (var (id, value) in await Collectors.OracleSql(db, ids.Except(report.Texts.Keys).ToArray(), true, ct))
            {
                report.Texts[id] = value.Text;
                catalog?.Remember(f.TargetId, id, value.Text);
            }
        }
        catch (Exception e) when (!ct.IsCancellationRequested && e is OracleException or OperationCanceledException)
        {
            report.Notes.Add("历史原文未取得。" + DatabaseProbe.Failure(e));
        }
        if (ids.Length > 0) report.Notes.Add($"按 SQL_ID 匹配到本实例原文 {report.Texts.Count} / {ids.Length} 条，来自历史库或已采集的同标识语句。缺失原文的记录保留 SQL_ID。");
    }
    public static bool Usable(DateTime start, DateTime end) => end > start && end <= start.Date.AddDays(1) && end - start <= TimeSpan.FromMinutes(65);

    // Restrict the transmitted rows to the seven leaderboards plus three CPU leaders per bucket.
    static string Sql(string grain) => $"""
        WITH raw_snaps AS (
          SELECT dbid,instance_number,snap_id,CAST(begin_interval_time AS DATE) t0,CAST(end_interval_time AS DATE) t1
          FROM dba_hist_snapshot WHERE dbid=(SELECT dbid FROM v$database) AND snap_id BETWEEN :snaplo AND :snaphi
        ), usable AS (
          SELECT dbid,instance_number,snap_id,TRUNC(t0+(t1-t0)/2,'{grain}') slot
          FROM raw_snaps WHERE t1>t0 AND t1<=TRUNC(t0)+1 AND t1-t0<=65/1440
            AND t0+(t1-t0)/2>=:dt0 AND t0+(t1-t0)/2<:dt1
        ), totals AS (
          SELECT w.slot,x.sql_id,SUM(NVL(x.cpu_time_delta,0)) cpu,SUM(NVL(x.elapsed_time_delta,0)) elapsed,
            SUM(NVL(x.executions_delta,0)) calls,SUM(NVL(x.buffer_gets_delta,0)) gets,COUNT(DISTINCT x.plan_hash_value) plans,
            MAX(x.module) KEEP (DENSE_RANK LAST ORDER BY NVL(x.cpu_time_delta,0)) module
          FROM usable w JOIN dba_hist_sqlstat x ON x.dbid=w.dbid AND x.instance_number=w.instance_number AND x.snap_id=w.snap_id
          WHERE x.snap_id BETWEEN :snaplo AND :snaphi AND x.sql_id IS NOT NULL
          GROUP BY GROUPING SETS ((w.slot,x.sql_id),(x.sql_id))
        ), ranked AS (
          SELECT t.*,SUM(cpu) OVER(PARTITION BY slot) total_cpu,SUM(elapsed) OVER(PARTITION BY slot) total_elapsed,
            ROW_NUMBER() OVER(PARTITION BY slot ORDER BY cpu DESC,sql_id) rc,
            ROW_NUMBER() OVER(PARTITION BY slot ORDER BY calls DESC,sql_id) rn,
            ROW_NUMBER() OVER(PARTITION BY slot ORDER BY gets DESC,sql_id) rg,
            ROW_NUMBER() OVER(PARTITION BY slot ORDER BY elapsed DESC,sql_id) re,
            ROW_NUMBER() OVER(PARTITION BY slot ORDER BY CASE WHEN calls>0 THEN elapsed/calls END DESC NULLS LAST,sql_id) ra,
            ROW_NUMBER() OVER(PARTITION BY slot ORDER BY CASE WHEN calls>0 THEN cpu/calls END DESC NULLS LAST,sql_id) rb,
            ROW_NUMBER() OVER(PARTITION BY slot ORDER BY CASE WHEN calls>0 THEN gets/calls END DESC NULLS LAST,sql_id) rd
          FROM totals t
        )
        SELECT slot,sql_id,cpu/1000000,elapsed/1000000,calls,gets,ROUND(cpu*100/NULLIF(total_cpu,0),3),plans,module,
            total_cpu/1000000,total_elapsed/1000000
        FROM ranked WHERE rc<=3 OR (slot IS NULL AND LEAST(rc,rn,rg,re,ra,rb,rd)<=50)
        ORDER BY slot,rc
        """;

    const string Ash = """
        WITH per_run AS (
          SELECT TRUNC(CAST(sample_time AS DATE),'HH24') slot,sql_id,instance_number,session_id,session_serial#,sql_exec_id,
            sql_exec_start,CAST(MAX(sample_time) AS DATE) last_seen,COUNT(*) samples,
            COUNT(CASE WHEN session_state='ON CPU' THEN 1 END) cpu_samples,
            COUNT(CASE WHEN session_state='WAITING' THEN 1 END) waits,
            COUNT(CASE WHEN LOWER(event) LIKE '%dblink%' THEN 1 END) links,
            MAX(event) KEEP(DENSE_RANK LAST ORDER BY sample_time) evt,
            MAX(CASE WHEN session_state='WAITING' AND blocking_session_status='VALID' AND blocking_session>0
                     THEN blocking_session END) KEEP(DENSE_RANK LAST ORDER BY sample_time) blocker,
            MAX(program) KEEP(DENSE_RANK LAST ORDER BY sample_time) prog,MAX(pga_allocated) pga
          FROM dba_hist_active_sess_history
          WHERE dbid=(SELECT dbid FROM v$database) AND snap_id BETWEEN :snaplo AND :snaphi
            AND sample_time>=CAST(:dt0 AS TIMESTAMP) AND sample_time<CAST(:dt1 AS TIMESTAMP)
            AND session_type='FOREGROUND' AND is_sqlid_current='Y' AND NVL(qc_session_id,0)=0
            AND sql_id IS NOT NULL AND sql_exec_id IS NOT NULL AND sql_exec_start IS NOT NULL
          GROUP BY instance_number,session_id,session_serial#,sql_id,sql_exec_id,sql_exec_start,
                   ROLLUP(TRUNC(CAST(sample_time AS DATE),'HH24'))
        ), ranked AS (
          SELECT p.*,ROUND((last_seen-sql_exec_start)*86400) secs,
            ROW_NUMBER() OVER(PARTITION BY slot ORDER BY last_seen-sql_exec_start DESC,instance_number,session_id,session_serial#,sql_id,sql_exec_id,sql_exec_start) rn
          FROM per_run p
        )
        SELECT slot,sql_id,instance_number,session_id,sql_exec_start,last_seen,secs,samples,cpu_samples,waits,links,evt,blocker,prog,pga
        FROM ranked WHERE rn<=50 AND secs>=:threshold ORDER BY slot,rn
        """;
}
