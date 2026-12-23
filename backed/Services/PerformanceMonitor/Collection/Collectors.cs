using System.Data.Common;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;
using Oracle.ManagedDataAccess.Client;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public record ConnectionInput(string Name, string Engine, string Address, int Port, string Database,
    string Username, string Password, string HostId, int Warn, int Critical, string OracleMode = "SERVICE_NAME",
    string? CertificateHost = null, bool TrustServerCertificate = false, long? ProjectId = null, string[]? Databases = null,
    bool MoveHistory = false)
{
    private string EffectiveCertificateHost => TrustServerCertificate ? "" : CertificateHost?.Trim() ?? "";

    // Inverse of Build for connections already in storage. Passwords never go to the editor.
    public static ConnectionInput Editor(Target target, string connection)
    {
        ConnectionInput Fields(string address, string port, string database, string username, string mode = "SERVICE_NAME") =>
            new(target.Name, target.Engine, address, int.Parse(port), database, username, "", target.HostId, target.Warn, target.Critical, mode,
                ProjectId: target.ProjectId, Databases: target.Databases);
        if (target.Engine == "SQL Server")
        {
            var sql = new SqlConnectionStringBuilder(connection);
            var match = Regex.Match(sql.DataSource, @"\Atcp:([^,]+),([0-9]+)\z", RegexOptions.IgnoreCase);
            if (!match.Success) throw new FormatException();
            return Fields(match.Groups[1].Value, match.Groups[2].Value, sql.InitialCatalog, sql.UserID) with
            { CertificateHost = sql.HostNameInCertificate, TrustServerCertificate = sql.TrustServerCertificate };
        }
        var oracle = new OracleConnectionStringBuilder(connection);
        string Field(string key) => Regex.Match(oracle.DataSource, @"\(" + key + @"=([^()]+)\)", RegexOptions.IgnoreCase).Groups[1].Value;
        var mode = Field("SERVICE_NAME").Length > 0 ? "SERVICE_NAME" : "SID";
        return Fields(Field("HOST"), Field("PORT"), Field(mode), oracle.UserID, mode);
    }

    public string[] SelectedDatabases() => Engine == "SQL Server" ? Databases ?? [Database] : [];

    public bool SameLogin(ConnectionInput other) =>
        Engine == other.Engine && Address == other.Address && Port == other.Port && Database == other.Database &&
        Username == other.Username && (Engine != "Oracle" || OracleMode == other.OracleMode) &&
        (Engine != "SQL Server" || (TrustServerCertificate == other.TrustServerCertificate &&
            string.Equals(EffectiveCertificateHost, other.EffectiveCertificateHost, StringComparison.OrdinalIgnoreCase)));

    public void Validate(bool requirePassword = true)
    {
        var certificateHost = EffectiveCertificateHost;
        if (string.IsNullOrWhiteSpace(Name) || Name.Length > 60)
            throw new ConnectionFieldException("name", "实例名称必填，最多 60 个字符。");
        if (Engine is not ("SQL Server" or "Oracle"))
            throw new ConnectionFieldException("engine", "请选择 SQL Server 或 Oracle。");
        if (!Regex.IsMatch(Address ?? "", @"\A[a-zA-Z0-9_.-]{1,253}\z"))
            throw new ConnectionFieldException("address", "服务器地址应填写主机名或 IP，不带协议和端口。");
        if (Port is < 1 or > 65535)
            throw new ConnectionFieldException("port", "端口须在 1 至 65535 之间。");
        if (Engine == "SQL Server")
        {
            var names = SelectedDatabases();
            if (names.Length is < 1 or > 256 || names[0] != Database ||
                names.Any(n => string.IsNullOrWhiteSpace(n) || n.Length > 128 || n.Any(char.IsControl)) ||
                names.Distinct(StringComparer.Ordinal).Count() != names.Length)
                throw new ConnectionFieldException("database", "请选择 1 至 256 个不同的数据库，首个库用作连接数据库。");
        }
        else if (!Regex.IsMatch(Database ?? "", @"\A[\p{L}0-9_.-]{1,128}\z"))
            throw new ConnectionFieldException("database", "请填写有效的数据库名、服务名或 SID。");
        if (string.IsNullOrWhiteSpace(Username))
            throw new ConnectionFieldException("username", "请填写监控账号。");
        if (requirePassword && string.IsNullOrEmpty(Password))
            throw new ConnectionFieldException("password", "请填写监控账号的密码。");
        if (Engine == "SQL Server" && certificateHost.Length != 0 &&
            (certificateHost.Length > 253 || Uri.CheckHostName(certificateHost) is not (UriHostNameType.Dns or UriHostNameType.IPv4)))
            throw new ConnectionFieldException("certificateHost", "证书主机名应与证书上的 DNS 名称或 IP 匹配，不带协议和端口。");
        if (!Regex.IsMatch(HostId ?? "", @"\A[a-zA-Z0-9_.-]{0,64}\z"))
            throw new ConnectionFieldException("hostId", "探针主机 ID 仅支持英文字母、数字、点、下划线和连字符，最多 64 个字符。未部署探针时可留空。");
        if (HostId == Demo.Target.HostId)
            throw new ConnectionFieldException("hostId", "该探针主机 ID 保留给演示。请选择在线探针或留空。");
        if (Warn < 1)
            throw new ConnectionFieldException("warn", "长请求阈值至少为 1 秒。");
        if (Critical <= Warn || Critical > 86400)
            throw new ConnectionFieldException("critical", "严重阈值须大于长请求阈值，且不超过 86400 秒。");
        if (Engine == "Oracle" && OracleMode is not ("SERVICE_NAME" or "SID"))
            throw new ConnectionFieldException("oracleMode", "请选择服务名或 SID。");
    }

    public string Build()
    {
        Validate();
        return Engine switch
        {
            "SQL Server" => new SqlConnectionStringBuilder
            {
                DataSource = $"tcp:{Address},{Port}",
                InitialCatalog = Database,
                UserID = Username,
                Password = Password,
                ConnectTimeout = 5,
                ApplicationName = "Guanmai",
                Encrypt = true,
                TrustServerCertificate = this.TrustServerCertificate,
                HostNameInCertificate = EffectiveCertificateHost
            }.ConnectionString,
            "Oracle" => new OracleConnectionStringBuilder
            {
                DataSource = $"(DESCRIPTION=(CONNECT_TIMEOUT=8)(ADDRESS=(PROTOCOL=TCP)(HOST={Address})(PORT={Port}))(CONNECT_DATA=({OracleMode}={Database})))",
                UserID = Username,
                Password = Password
            }.ConnectionString,
            _ => throw new ArgumentException()
        };
    }
}

public static partial class Collectors
{
    const string SqlServer = """
        SELECT /* AiAgent:monitor */ s.session_id, s.program_name, s.login_time, r.request_id, r.start_time,
               r.total_elapsed_time, r.wait_type, r.wait_time, r.blocking_session_id,
               s.open_transaction_count, r.cpu_time, r.logical_reads,
               r.sql_handle, r.statement_start_offset, r.statement_end_offset,
               s.host_name,s.login_name,s.memory_usage,txt.text,stats.execution_count,stats.total_elapsed_time,stats.total_worker_time,
               CASE WHEN r.request_id IS NOT NULL AND txt.objectid IS NULL AND submitted.event_type='Language Event'
                    THEN submitted.event_info END, DB_NAME(COALESCE(r.database_id, s.database_id))
        FROM sys.dm_exec_sessions s
        LEFT JOIN sys.dm_exec_requests r ON r.session_id=s.session_id
        OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) txt
        OUTER APPLY sys.dm_exec_input_buffer(s.session_id,r.request_id) submitted
        OUTER APPLY (
           SELECT TOP (1) execution_count,total_elapsed_time,total_worker_time
           FROM sys.dm_exec_query_stats q
           WHERE q.plan_handle=r.plan_handle AND q.sql_handle=r.sql_handle
             AND q.statement_start_offset=r.statement_start_offset AND q.statement_end_offset=r.statement_end_offset
           ORDER BY q.last_execution_time DESC
        ) stats
        WHERE s.session_id<>@@SPID AND s.is_user_process=1
          AND (r.request_id IS NOT NULL OR EXISTS
              (SELECT 1 FROM sys.dm_exec_requests w WHERE w.blocking_session_id=s.session_id))
        """;
    const string Oracle = """
        SELECT s.sid, s.program, s.serial#, s.sql_id, s.sql_exec_id, s.sql_exec_start,
               ROUND((SYSDATE-s.sql_exec_start)*86400),
               CASE WHEN s.state='WAITING' THEN s.event END,
               CASE WHEN s.state='WAITING' THEN s.seconds_in_wait ELSE 0 END,
               CASE WHEN s.blocking_session_status='VALID' THEN s.blocking_session END,
               s.status, CASE WHEN s.taddr IS NULL THEN 0 ELSE 1 END, s.sql_child_number,
               CASE WHEN s.blocking_session_status='VALID' AND s.blocking_instance<>TO_NUMBER(SYS_CONTEXT('USERENV','INSTANCE'))
                    THEN s.blocking_instance END,
               s.machine,s.username,s.prev_sql_id
        FROM v$session s WHERE s.type='USER' AND s.sid<>TO_NUMBER(SYS_CONTEXT('USERENV','SID'))
          AND (s.status='ACTIVE' OR EXISTS (SELECT 1 FROM v$session w
               WHERE w.blocking_session_status='VALID' AND w.blocking_session=s.sid
                 AND w.blocking_instance=TO_NUMBER(SYS_CONTEXT('USERENV','INSTANCE'))))
        """;

    internal static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)))[..16];
    internal static DbConnection Connect(string engine, string connection) =>
        engine == "SQL Server" ? new SqlConnection(connection) : new OracleConnection(connection);

    public static async Task<Frame> Read(string engine, string connection, int warn, CancellationToken ct, bool test = false, Frame? prior = null, string[]? databases = null, int recentInterval = 0)
    {
        await using var db = Connect(engine, connection);
        await db.OpenAsync(ct);
        return await Snapshot(db, warn, ct, test, prior: prior, databases: databases, recentInterval: recentInterval);
    }

    internal static async Task<Frame> Snapshot(DbConnection db, int warn, CancellationToken ct, bool test = false, bool detailsEnabled = true, Frame? prior = null, string[]? databases = null, int recentInterval = 0)
    {
        bool ms = db is SqlConnection;
        await using var cmd = db.CreateCommand();
        cmd.CommandTimeout = 4;
        if (ms)
        {
            cmd.CommandText = MonitorTag + """
                SELECT /* AiAgent:monitor */ HAS_PERMS_BY_NAME(NULL,NULL,CASE WHEN CAST(SERVERPROPERTY('ProductMajorVersion') AS int)>=16
                  THEN 'VIEW SERVER PERFORMANCE STATE' ELSE 'VIEW SERVER STATE' END)
                """;
            if (await cmd.ExecuteScalarAsync(ct) is not int allowed || allowed != 1) throw new UnauthorizedAccessException();
        }
        if (test)
        {
            cmd.CommandText = ms ? MonitorTag + "SELECT /* AiAgent:monitor */ TOP 0 text FROM sys.dm_exec_sql_text(NULL)" : "SELECT sql_text FROM v$sql WHERE 1=0";
            await cmd.ExecuteScalarAsync(ct);
        }
        cmd.CommandText = ms ? MonitorTag + SqlServer : Oracle;
        if (ms && databases is { Length: > 0 })
        {
            var parameters = SqlDatabaseScope.Bind(cmd, databases);
            cmd.CommandText += "\n AND COALESCE(r.database_id,s.database_id) IN (" +
                string.Join(",", parameters.Select(p => $"DB_ID({p})")) + ")";
        }
        var observedAt = Sampler.Now;
        var rows = new List<RequestRow>();

        await using (var reader = await cmd.ExecuteReaderAsync(ct))
        {
            string S(int i) => reader[i].ToString() ?? "";
            int N(int i) => reader.IsDBNull(i) ? 0 : Convert.ToInt32(reader[i]);
            while (await reader.ReadAsync(ct))
            {
                var sid = N(0);
                bool idle = ms ? reader.IsDBNull(3) : S(10) != "ACTIVE";
                bool reliable = idle || !(reader.IsDBNull(3) || reader.IsDBNull(4) || (!ms && reader.IsDBNull(5)));
                var key = ms ? $"{sid}/{reader.GetDateTime(2).Ticks}/{S(3)}/{(idle ? 0 : reader.GetDateTime(4).Ticks)}"
                    : $"{sid}/{S(2)}/" + (idle ? "" : $"{S(3)}/{S(4)}/{(reader.IsDBNull(5) ? 0 : reader.GetDateTime(5).Ticks)}");
                int? elapsed = idle || reader.IsDBNull(ms ? 5 : 6) ? null : ms ? N(5) / 1000 : N(6);
                var handle = ms ? reader[12] is byte[] bytes ? Convert.ToHexString(bytes) + "/" + S(13) : "" : S(3);
                var blocker = N(ms ? 8 : 9);
                string? sqlId = !ms && !idle && Regex.IsMatch(handle, "^[a-z0-9]{13}$") ? handle : null;
                var previousId = !ms && sqlId == null && Regex.IsMatch(S(16), "^[a-z0-9]{13}$") ? S(16) : null;
                var statement = idle ? "空闲会话" : handle == "" ? "当前无 SQL 标识" : "未取得 SQL 原文";
                long? count = null;
                double? average = null, cpuMs = null;
                bool original = false;
                if (ms && !idle && detailsEnabled && !reader.IsDBNull(18))
                {
                    var batch = S(18);
                    int start = N(13) / 2, end = N(14);
                    statement = start >= 0 && start < batch.Length ? batch[start..(end >= 0 && end / 2 >= start && end / 2 < batch.Length ? end / 2 + 1 : batch.Length)] : batch;
                    // Auto-parameterized ad-hoc plans may omit the caller's literal values.
                    var submitted = S(22);
                    if (submitted.Length > 0 && batch.TrimStart().StartsWith("(@", StringComparison.Ordinal)
                        && !submitted.TrimEnd().TrimEnd(';').Contains(';')) statement = submitted;
                    original = true;
                    if (!reader.IsDBNull(19))
                    {
                        count = Convert.ToInt64(reader[19]);
                        if (count > 0) average = Convert.ToDouble(reader[20]) / 1000 / count;
                        cpuMs = Convert.ToDouble(reader[21]) / 1000;
                    }
                }
                rows.Add(new(sid, Hash(key), S(1), statement, handle == "" ? "—" : Hash(handle),
                    elapsed, idle ? "" : S(ms ? 6 : 7), idle ? 0 : ms ? N(7) / 1000 : N(8), blocker, idle, N(ms ? 9 : 11) > 0,
                    ms && !idle ? N(10) : null, ms && !idle ? Convert.ToInt64(reader[11]) : null, reliable,
                    ms || reader.IsDBNull(13) ? null : N(13), Hash($"{sid}/{(ms ? reader.GetDateTime(2).Ticks : N(2))}"),
                    sqlId, count, average, cpuMs, ms ? N(17) / 128d : null, Machine: S(ms ? 15 : 14), Username: S(ms ? 16 : 15), PreviousId: previousId, Original: original, Database: ms ? S(23) : null));
            }
        }
        if (test && !ms && rows.Count == 0)
        {
            cmd.CommandText = "SELECT COUNT(*) FROM v$session WHERE sid<>TO_NUMBER(SYS_CONTEXT('USERENV','SID'))";
            if (Convert.ToInt32(await cmd.ExecuteScalarAsync(ct)) == 0) throw new UnauthorizedAccessException();
        }
        var frame = new Frame(observedAt, rows.ToArray());
        if (!ms) return await EnrichOracle((OracleConnection)db, frame, detailsEnabled, ct, prior);
        if (test || !detailsEnabled || databases is not { Length: > 0 }) return frame;

        var recent = prior?.RecentSql;
        if (recent == null || observedAt < recent.At || observedAt - recent.At >= recentInterval ||
            recent.Rows.Any(row => !databases.Contains(row.Database, StringComparer.Ordinal)))
            recent = await ReadRecentSql(db, databases, observedAt, ct);
        return frame with { RecentSql = recent };
    }

    public static Frame Rates(Frame frame, Frame prior, bool oracle = false, int seconds = 5)
    {
        long interval = (frame.CpuAtMs ?? frame.At * 1000) - (prior.CpuAtMs ?? prior.At * 1000);
        if (interval <= 0 || interval > Math.Max(20000, seconds * 2000) || frame.Error != null || prior.Error != null) return frame;
        // Oracle's DB CPU belongs to the session. SQL Server's CPU belongs to the request.
        string? Identity(RequestRow r) => oracle ? r.SessionKey : r.Reliable ? r.Key : null;
        var old = prior.Rows.Where(r => r.Cpu != null && Identity(r) != null).DistinctBy(Identity).ToDictionary(r => Identity(r)!);
        return frame with
        {
            Rows = frame.Rows.Select(r =>
            {
                if (Identity(r) is not { } id || !old.TryGetValue(id, out var p) || r.Cpu == null || r.Cpu < p.Cpu) return r;
                return r with { CpuPercent = Math.Round((r.Cpu!.Value - p.Cpu!.Value) * 100d / interval, 2) };
            }).ToArray()
        };
    }
}
