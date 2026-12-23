using AiAgent.Backend.Services.Auth;
using Microsoft.Data.SqlClient;

namespace AiAgent.Backend.Services.PerformanceMonitor;

internal sealed record DbaRequest(string TargetId, string? Database, bool Analyze = false);

internal static class DbaDiagnosis
{
    public static async Task<IResult> Run(DbaRequest input, Storage storage, MonitorSecrets secrets, AiReviewer ai,
        HttpContext http, CancellationToken ct)
    {
        var admin = http.Features.Get<AuthenticatedUser>()?.IsAdministrator == true;
        if (input.Analyze && !admin) return Results.StatusCode(403);
        if (string.IsNullOrWhiteSpace(input.TargetId)) return Results.BadRequest("请选择实例。");
        using var source = CancellationTokenSource.CreateLinkedTokenSource(ct);
        bool Allowed(Target t) => PerformanceMonitorEndpoints.CanRead(http,t);
        var (target,secret) = storage.BeginDiagnosis(input.TargetId,source,Allowed);
        if (target == null) return Results.NotFound();
        if (secret == null && !Allowed(target)) return Results.StatusCode(403);
        if (target.Paused) return Results.BadRequest("该实例已暂停采集，请先恢复。");
        if (target.Engine != "SQL Server" || target.Id == Demo.Target.Id) return Results.BadRequest("请选择已配置的 SQL Server 实例。");
        if (secret == null) return Results.StatusCode(429);
        try
        {
            var connection = secrets.Unprotect(secret);
            var names = SqlDatabaseScope.For(target,connection);
            var name = string.IsNullOrEmpty(input.Database) ? names[0] : input.Database;
            if (!names.Contains(name,StringComparer.Ordinal)) return Results.BadRequest("数据库不在实例监测范围内。");
            var result = await Read(connection,name,source.Token);
            result.AiEnabled = admin && ai.Enabled;
            if (!admin) result.SetupSql = null;
            source.Token.ThrowIfCancellationRequested();
            if (!Allowed(target)) return Results.StatusCode(403);
            if (input.Analyze)
            {
                try { result.Answer = await ai.Diagnose(result,source.Token); }
                catch (InvalidDataException ex) { result.Warnings["ai"] = ex.Message; }
            }
            source.Token.ThrowIfCancellationRequested();
            return Allowed(target) ? Results.Ok(result) : Results.StatusCode(403);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return Results.BadRequest("实例已暂停或配置发生变化，请刷新后重试。");
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && ex is SqlException or InvalidOperationException or
            System.Security.Cryptography.CryptographicException or ArgumentException)
        {
            return Results.BadRequest("无法读取诊断数据，请在实例管理检查连接、所选数据库及监测账号权限。");
        }
        finally { storage.EndDiagnosis(input.TargetId,source); }
    }

    internal static async Task<DbaEvidence> Read(string connection, string database, CancellationToken ct)
    {
        var settings = new SqlConnectionStringBuilder(connection) { InitialCatalog = database, ConnectTimeout = 5 };
        await using var db = new SqlConnection(settings.ConnectionString);
        await db.OpenAsync(ct);
        var result = new DbaEvidence();
        await using var identity = db.CreateCommand();
        identity.CommandText = Collectors.MonitorTag + "SELECT /* AiAgent:monitor */ DB_ID(),DB_NAME()";
        identity.CommandTimeout = 4;
        int dbId;
        await using (var reader = await identity.ExecuteReaderAsync(ct))
        {
            if (!await reader.ReadAsync(ct)) throw new InvalidOperationException();
            dbId = Convert.ToInt32(reader[0]);
            database = reader.GetString(1);
        }

        async Task Section(string key, string sql, Action<SqlDataReader> consume, Action<SqlCommand>? bind = null)
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                await using var cmd = db.CreateCommand();
                cmd.CommandTimeout = 6;
                cmd.CommandText = Collectors.MonitorTag + sql;
                bind?.Invoke(cmd);
                await using var reader = await cmd.ExecuteReaderAsync(ct);
                while (await reader.ReadAsync(ct)) consume(reader);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested && ex is SqlException or InvalidOperationException or System.Xml.XmlException)
            {
                result.Warnings[key] = ex is SqlException { Number: -2 } ? "读取超时，结果可能不完整。" :
                    ex is SqlException sqlError ? $"无法读取（SQL Server {sqlError.Number}），请检查版本和查看权限。" : "连接中断或数据格式不可用。";
            }
        }

        var session = $"AiAgent_SlowSql_{dbId}";
        var found = new HashSet<string>();
        await Section("events", DbaQueries.Events, r => {
            var name = r.GetString(0);
            found.Add(name);
            var health = name == "system_health";
            try
            {
                if (r.IsDBNull(1)) throw new System.Xml.XmlException();
                result.ReadEvents(r.GetString(1),health,dbId,database,Convert.ToInt64(r[2]));
            }
            catch (System.Xml.XmlException)
            {
                result.Warnings[health ? "deadlocks" : "slow"] = "扩展事件缓冲区无法解析，结果可能不完整。";
            }
        }, cmd => cmd.Parameters.Add("@session", System.Data.SqlDbType.NVarChar,128).Value = session);
        if (found.Contains(session)) result.SlowSource = session;
        else if (found.Any(n=>n is "DBADash_1" or "DBADash_2"))
            result.SlowSource = "DBA Dash · " + string.Join(" / ", found.Where(n=>n is "DBADash_1" or "DBADash_2").Order());
        else
        {
            result.Warnings["slow"] = result.Warnings.GetValueOrDefault("events") ?? $"未发现运行中的 {session} 环形缓冲区，请联系 DBA 核查扩展事件。";
            if (!result.Warnings.ContainsKey("events")) result.SetupSql = DbaQueries.Setup(dbId);
        }
        if (!found.Contains("system_health"))
            result.Warnings["deadlocks"] = result.Warnings.GetValueOrDefault("events") ?? "未发现 system_health 环形缓冲区。";

        string? state = null;
        await Section("queries", "SELECT /* AiAgent:monitor */ actual_state_desc FROM sys.database_query_store_options", r => state = r.GetString(0));
        if (state is "READ_WRITE" or "READ_ONLY")
        {
            if (state == "READ_ONLY") result.Warnings["queries"] = "Query Store 只读，近期数据可能不完整。";
            var today = new DateTimeOffset(result.At.ToOffset(TimeSpan.FromHours(8)).Date,TimeSpan.FromHours(8));
            await Section("queries", DbaQueries.Baselines, r => {
                long Count(int i) => Convert.ToInt64(r[i]);
                double Ms(int i) => Convert.ToDouble(r[i]);
                var row = result.Queries.LastOrDefault();
                if (row?.Id != Count(0))
                {
                    row = new(Count(0),r.GetString(1),Count(2),Ms(3)/Count(2),Count(4),Count(4)>0 ? Ms(5)/Count(4) : null,[]);
                    result.Queries.Add(row);
                }
                row.Plans.Add(new(Count(6),Count(7),Ms(8),r.GetDateTimeOffset(9),r.GetBoolean(10),
                    DbaEvidence.Operators(Text(r,11))));
            }, cmd => cmd.Parameters.Add("@today", System.Data.SqlDbType.DateTimeOffset).Value = today);
        }
        else result.Warnings.TryAdd("queries", "Query Store 未启用或不可用，计划对比和基线需要 SQL Server 2016 及以上且已开启 Query Store。");

        await Section("missing", DbaQueries.Missing, r => result.Missing.Add(new(Text(r,0),Text(r,1),Text(r,2),Text(r,3),
            Convert.ToInt64(r[4]),Convert.ToDouble(r[5]),Convert.ToDouble(r[6]))));
        await Section("duplicates", DbaQueries.Duplicates, r => result.Duplicates.Add(new(Text(r,0),Text(r,1),Text(r,2))));
        result.Diagnose();
        return result;
    }

    static string Text(SqlDataReader r, int i) => r.IsDBNull(i) ? "" : r.GetString(i);
}
