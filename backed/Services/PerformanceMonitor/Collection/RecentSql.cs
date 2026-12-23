using System.Data.Common;
using Microsoft.Data.SqlClient;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public static partial class Collectors
{
    // Mark the entire batch. The offsets returned by query_stats exclude leading comments.
    internal const string MonitorTag = "/* AiAgent:monitor */ ";

    internal static async Task<RecentSql> ReadRecentSql(DbConnection db, string[] databases, long at, CancellationToken ct)
    {
        var rows = new List<CompletedSql>();
        try
        {
            await using var cmd = db.CreateCommand();
            cmd.CommandTimeout = 2;
            var parameters = SqlDatabaseScope.Bind(cmd, databases);
            // For ad-hoc SQL, sql_text.dbid can be NULL. Match the plan's compilation context instead.
            // Compatibility level 100 lacks TRY_CONVERT. Only the dbid attribute has a known integer value.
            cmd.CommandText = MonitorTag + $"""
                SELECT TOP (20) d.name, DATEDIFF(second,q.last_execution_time,GETDATE()),
                       q.last_elapsed_time, q.last_worker_time, q.last_logical_reads, q.execution_count,
                       LEFT(SUBSTRING(txt.text,q.statement_start_offset/2+1,
                           (CASE WHEN q.statement_end_offset=-1 THEN DATALENGTH(txt.text)
                                 ELSE q.statement_end_offset END-q.statement_start_offset)/2+1), 2049)
                FROM sys.dm_exec_query_stats q
                CROSS APPLY sys.dm_exec_plan_attributes(q.plan_handle) attr
                JOIN sys.databases d ON d.database_id=CONVERT(int, CASE WHEN attr.attribute=N'dbid' THEN attr.value END)
                CROSS APPLY sys.dm_exec_sql_text(q.sql_handle) txt
                WHERE q.last_execution_time >= DATEADD(second,-60,GETDATE())
                  AND attr.attribute='dbid' AND d.name IN ({string.Join(",", parameters)})
                  AND d.state=0 AND HAS_DBACCESS(d.name)=1
                  AND txt.text IS NOT NULL AND CHARINDEX(N'{MonitorTag}',txt.text)=0
                ORDER BY q.last_execution_time DESC, q.last_elapsed_time DESC
                """;
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
            {
                var sql = reader.GetString(6);
                if (string.IsNullOrWhiteSpace(sql)) continue;
                rows.Add(new(reader.GetString(0), sql.Length > 2048 ? sql[..2048] : sql,
                    at - Math.Max(0, reader.GetInt32(1)), reader.GetInt64(2) / 1000d,
                    reader.GetInt64(3) / 1000d, reader.GetInt64(4), reader.GetInt64(5), sql.Length > 2048));
            }
            return new(at, rows.ToArray());
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && ex is SqlException or TimeoutException or OperationCanceledException)
        {
            // Cache visibility is optional. A failed lookup must not turn a successful live sample into a gap.
            return new(at, [], "未能读取 SQL Server 计划缓存。" + DatabaseProbe.Failure(ex, connected: true));
        }
    }
}
