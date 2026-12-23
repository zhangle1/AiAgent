namespace AiAgent.Backend.Services.PerformanceMonitor;

// Only the SELECT statements below run on the monitored connection.
internal static class DbaQueries
{
    // Displayed to an administrator for review in SSMS. Never executed by the collector.
    internal static string Setup(int id) => $$"""
        -- 在目标实例的所选库执行。两个 duration 的单位均为微秒，默认 1 秒。
        IF DB_ID() <> {{id}} OR EXISTS (SELECT 1 FROM sys.server_event_sessions WHERE name=N'AiAgent_SlowSql_{{id}}')
        BEGIN
            RAISERROR(N'请检查当前数据库或已有的同名会话。',16,1);
            RETURN;
        END;
        CREATE EVENT SESSION [AiAgent_SlowSql_{{id}}] ON SERVER
        ADD EVENT sqlserver.rpc_completed(
          ACTION(sqlserver.database_name,sqlserver.database_id)
          WHERE (sqlserver.database_id={{id}} AND duration>=1000000)),
        ADD EVENT sqlserver.sql_batch_completed(
          ACTION(sqlserver.database_name,sqlserver.database_id)
          WHERE (sqlserver.database_id={{id}} AND duration>=1000000))
        ADD TARGET package0.ring_buffer(SET max_memory=1024, max_events_limit=2000)
        WITH (MAX_DISPATCH_LATENCY=5 SECONDS,STARTUP_STATE=ON);
        ALTER EVENT SESSION [AiAgent_SlowSql_{{id}}] ON SERVER STATE=START;
        -- 停用并删除时单独执行下一行
        -- DROP EVENT SESSION [AiAgent_SlowSql_{{id}}] ON SERVER;
        """;

    internal const string Events = """
        SELECT /* AiAgent:monitor */ s.name, CONVERT(nvarchar(max),t.target_data),s.dropped_event_count
        FROM sys.dm_xe_sessions s JOIN sys.dm_xe_session_targets t ON s.address=t.event_session_address
        WHERE t.target_name='ring_buffer' AND (
            s.name IN ('system_health',@session) OR
            (s.name IN ('DBADash_1','DBADash_2') AND NOT EXISTS (
              SELECT 1 FROM sys.dm_xe_sessions x JOIN sys.dm_xe_session_targets y ON x.address=y.event_session_address
              WHERE x.name=@session AND y.target_name='ring_buffer'
            )))
        """;

    // Split at China Standard Time midnight. Attribute each aggregate to its last execution.
    // Multiple runtime rows per interval/plan are normal while the interval remains open.
    internal const string Baselines = """
        WITH totals AS (
          SELECT p.query_id, p.plan_id,
            SUM(CASE WHEN r.last_execution_time>=@today THEN r.count_executions ELSE 0 END) AS n,
            SUM(CASE WHEN r.last_execution_time>=@today THEN r.avg_duration*r.count_executions ELSE 0 END)/1000.0 AS ms,
            SUM(CASE WHEN r.last_execution_time<@today THEN r.count_executions ELSE 0 END) AS old_n,
            SUM(CASE WHEN r.last_execution_time<@today THEN r.avg_duration*r.count_executions ELSE 0 END)/1000.0 AS old_ms,
            MAX(r.last_execution_time) AS last_at
          FROM sys.query_store_runtime_stats r
          JOIN sys.query_store_plan p ON p.plan_id=r.plan_id
          WHERE r.execution_type=0 AND r.last_execution_time>=DATEADD(day,-1,@today)
          GROUP BY p.query_id,p.plan_id
        ), ranked AS (
          SELECT query_id,plan_id,last_at,
            SUM(n) OVER(PARTITION BY query_id) AS executions,
            SUM(ms) OVER(PARTITION BY query_id) AS elapsed,
            SUM(old_n) OVER(PARTITION BY query_id) AS old_executions,
            SUM(old_ms) OVER(PARTITION BY query_id) AS old_elapsed,
            ROW_NUMBER() OVER(PARTITION BY query_id ORDER BY last_at DESC,plan_id DESC) AS rank_no,
            (ms+old_ms)/NULLIF(n+old_n,0) AS plan_ms, n+old_n AS plan_count
          FROM totals
        ), candidates AS (
          SELECT r.*, LEFT(t.query_sql_text,2048) AS statement_text,
                 DENSE_RANK() OVER(ORDER BY elapsed-COALESCE(old_elapsed/NULLIF(old_executions,0)*executions,0) DESC,r.query_id) AS priority
          FROM ranked r
          JOIN sys.query_store_query q ON q.query_id=r.query_id
          JOIN sys.query_store_query_text t ON t.query_text_id=q.query_text_id
          WHERE rank_no<=2 AND executions>0 AND q.is_internal_query=0
            AND t.is_part_of_encrypted_module=0 AND t.has_restricted_text=0
            AND t.query_sql_text NOT LIKE N'%/* AiAgent:monitor */%'
        )
        SELECT c.query_id,c.statement_text,c.executions,c.elapsed,c.old_executions,c.old_elapsed,
               c.plan_id,c.plan_count,c.plan_ms,c.last_at,p.is_forced_plan,
               CASE WHEN DATALENGTH(p.query_plan)<=262144 THEN p.query_plan END
        FROM candidates c JOIN sys.query_store_plan p ON p.plan_id=c.plan_id
        WHERE c.priority<=25 ORDER BY c.priority,c.rank_no
        """;

    internal const string Missing = """
        SELECT /* AiAgent:monitor */ TOP (30) QUOTENAME(OBJECT_SCHEMA_NAME(d.object_id))+'.'+QUOTENAME(OBJECT_NAME(d.object_id)),
            d.equality_columns,d.inequality_columns,d.included_columns,
            s.user_seeks+s.user_scans AS hits, s.avg_user_impact,
            s.avg_total_user_cost*s.avg_user_impact/100*(s.user_seeks+s.user_scans) AS score
        FROM sys.dm_db_missing_index_details d
        JOIN sys.dm_db_missing_index_groups g ON d.index_handle=g.index_handle
        JOIN sys.dm_db_missing_index_group_stats s ON g.index_group_handle=s.group_handle
        WHERE d.database_id=DB_ID() AND OBJECT_NAME(d.object_id) IS NOT NULL
        ORDER BY score DESC
        """;

    internal const string Duplicates = """
        WITH candidates AS (
          SELECT /* AiAgent:monitor */ object_id,index_id,name,data_space_id FROM sys.indexes
          WHERE type=2 AND is_hypothetical=0 AND is_disabled=0 AND is_unique=0 AND has_filter=0
            AND OBJECTPROPERTY(object_id,'IsUserTable')=1
        )
        SELECT TOP (30) QUOTENAME(OBJECT_SCHEMA_NAME(a.object_id))+'.'+QUOTENAME(OBJECT_NAME(a.object_id)),
               a.name,b.name
        FROM candidates a JOIN candidates b ON b.object_id=a.object_id AND b.index_id>a.index_id
          AND a.data_space_id=b.data_space_id
        WHERE NOT EXISTS (
          SELECT column_id,key_ordinal,is_descending_key,is_included_column,partition_ordinal
          FROM sys.index_columns WHERE object_id=a.object_id AND index_id=a.index_id
          EXCEPT
          SELECT column_id,key_ordinal,is_descending_key,is_included_column,partition_ordinal
          FROM sys.index_columns WHERE object_id=b.object_id AND index_id=b.index_id
        ) AND NOT EXISTS (
          SELECT column_id,key_ordinal,is_descending_key,is_included_column,partition_ordinal
          FROM sys.index_columns WHERE object_id=b.object_id AND index_id=b.index_id
          EXCEPT
          SELECT column_id,key_ordinal,is_descending_key,is_included_column,partition_ordinal
          FROM sys.index_columns WHERE object_id=a.object_id AND index_id=a.index_id
        ) ORDER BY a.object_id,a.index_id,b.index_id
        """;
}
