using System.ComponentModel;
using System.Data.Common;
using System.Security.Authentication;
using System.Diagnostics;
using System.Net.Sockets;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;
using Oracle.ManagedDataAccess.Client;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public record ProbeCheck(string Label, string Status, string Detail, string? Stage = null);
public record ProbeResult(string Name, string Engine, long At, IReadOnlyList<ProbeCheck> Checks, string Markdown);

public record ConnectionFailure(string Stage, string Message, string? Field = null);

public sealed class ConnectionFieldException(string field, string message) : ArgumentException(message)
{
    public string Field { get; } = field;
}

public static class DatabaseProbe
{
    public static string Failure(Exception ex, bool connected = false) => DescribeFailure(ex, connected).Message;

    public static ConnectionFailure DescribeFailure(Exception ex, bool connected = false)
    {
        // Read only known codes. Driver messages may include account or connection details.
        int? sqlCode = null;
        bool oracleWrapper = false;
        ConnectionFailure? transport = null;
        for (Exception? error = ex; error != null; error = error.InnerException)
        {
            if (error is SqlException sql)
            {
                sqlCode = sql.Number;
                foreach (SqlError item in sql.Errors)
                    if (SqlFailure(item.Number, connected) is { } known) return known;
            }
            if (error is Win32Exception native && SqlFailure(native.NativeErrorCode, connected) is { } nativeFailure)
                return nativeFailure;
            if (error is AuthenticationException)
                return new("tls", "无法完成 TLS 握手。请核对数据库服务器的证书和客户端的信任链。");
            if (error is OracleException oracle)
            {
                if (oracle.Number != 50201 && oracle.Number > 0) return DescribeOracleFailure(oracle.Number);
                oracleWrapper |= oracle.Number == 50201;
            }
            if (sqlCode == null)
            {
                foreach (Match match in Regex.Matches(error.Message, @"\bORA-([0-9]{5})\b"))
                {
                    var number = int.Parse(match.Groups[1].Value);
                    if (number == 50201) { oracleWrapper = true; continue; }
                    if (oracleWrapper || error is OracleException) return DescribeOracleFailure(number);
                }
            }
            if (error is SocketException socket)
                transport = socket.SocketErrorCode switch
                {
                    SocketError.ConnectionRefused => new("network", "目标端口拒绝连接，请核对地址、端口及监听状态。"),
                    SocketError.HostNotFound => new("network", "无法解析数据库主机名，请检查 DNS。"),
                    SocketError.TimedOut => Timeout(connected),
                    _ => new("network", connected ? "查询时网络连接中断，请检查数据库与后端间的网络。" : "无法建立网络连接，请检查后端到服务器和端口的连通性。")
                };
            if (error is UnauthorizedAccessException)
                return new("permissions", "数据库连接已建立，但监控账号缺少跨会话读取权限。");
            if (error is OperationCanceledException or TimeoutException) transport ??= Timeout(connected);
        }
        if (oracleWrapper)
            return transport == null ? DescribeOracleFailure(50201) : transport with { Message = "ORA-50201 " + transport.Message };
        if (transport != null) return transport;
        var prefix = sqlCode is { } numberCode ? $"SQL Server {numberCode}。 " : "";
        return connected
            ? new("read", prefix + "数据库连接已建立，但读取监控数据失败。")
            : new("connect", prefix + "未能建立数据库连接。请核对服务器地址、端口及数据库是否在线。");
    }

    static ConnectionFailure Timeout(bool connected) => connected
        ? new("read", "数据库连接已建立，但监控查询超时。请检查数据库负载。")
        : new("connect", "数据库连接或登录握手超时。请检查后端到数据库的网络和数据库负载。");

    static ConnectionFailure? SqlFailure(int code, bool connected) => code switch
    {
        unchecked((int)0x80090325) or unchecked((int)0x800B0109) =>
            new("tls", $"证书链不受信任（0x{code:X8}）。请让管理员在 AiAgent 后端运行环境安装签发此证书的可信 CA 链，再重新测试。"),
        unchecked((int)0x800B010F) =>
            new("tls", "证书名称不匹配。请使用证书中的服务器名称，或填写「证书主机名」。"),
        unchecked((int)0x800B0101) =>
            new("tls", "服务器证书已过期或尚未生效。请核对证书有效期和服务器时钟。"),
        18456 or 18452 or 18487 or 18488 =>
            new("auth", $"SQL Server {code}。服务器拒绝登录，请核对账号、密码和账号状态。"),
        4060 or 4064 =>
            new("database", $"SQL Server {code}。无法打开数据库，请核对名称、数据库状态和账号访问权限。"),
        229 or 297 or 300 =>
            new("permissions", $"SQL Server {code}。已连接，但监控账号缺少所需的读取权限。"),
        53 or 10061 or 11001 =>
            new("network", $"SQL Server {code}。无法连接目标服务，请核对服务器地址、端口和监听状态。"),
        -2 or 258 or 10060 => Timeout(connected),
        _ => null
    };

    static ConnectionFailure DescribeOracleFailure(int number) => new(number switch
    {
        1017 or 28000 or 28001 => "auth",
        942 or 1031 => "permissions",
        12541 or 12545 or 12170 or 12535 => "network",
        _ => "connect"
    }, OracleFailure(number));

    public static string OracleFailure(int number)
    {
        var hint = number switch
        {
            50201 => "Oracle 连接失败或连接描述无法解析。请从平台服务器核对地址、端口、监听和服务名或 SID。",
            12541 => "未连接到 Oracle 监听器。请在平台服务器检查数据库地址和端口，并在数据库主机确认监听已启动。",
            12545 => "无法访问目标主机，请核对地址和 DNS 解析。",
            12154 => "无法解析 Oracle 连接标识，请核对连接描述和服务名。",
            12504 => "监听器未收到服务名，请填写 SERVICE_NAME。",
            12514 => "监听未注册该服务名，请核对 SERVICE_NAME，勿填写账号或架构名。",
            12505 => "监听未注册该 SID，请核对实例号或切换到服务名。",
            1017 => "账号或密码不正确，请核实后再试。",
            28000 => "账号已锁定，请联系 DBA。",
            28001 => "账号密码已过期，请联系 DBA。",
            942 or 1031 => "视图不可见或读取权限不足，请联系 DBA 核对授权。",
            12170 or 12535 => "连接超时，请从平台服务器检查内网路由、防火墙和监听端口。",
            _ => "请联系 DBA 核查对应的 Oracle 错误。"
        };
        return $"ORA-{number:D5} {hint}";
    }

    public static async Task<ProbeResult> Run(string name, string engine, string connection, int warn, CancellationToken ct, string[]? databases = null)
    {
        var checks = new List<ProbeCheck>();
        Frame? snapshot = null;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        var token = timeout.Token;
        bool oracle = engine == "Oracle";
        var clock = Stopwatch.StartNew();
        await using var db = Collectors.Connect(engine, connection);
        try
        {
            await db.OpenAsync(token);
            checks.Add(new("连接与认证", "通过", $"{engine} {db.ServerVersion}，打开连接耗时 {clock.ElapsedMilliseconds} ms（可能复用连接池）"));
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            var failure = DescribeFailure(ex);
            checks.Add(new("连接与认证", "失败", failure.Message, failure.Stage));
            return Result();
        }

        if (!oracle && databases is { Length: > 0 })
        {
            try
            {
                await SqlDatabaseScope.Verify(db, databases, token);
                checks.Add(new("监测范围", "通过", string.Join("、", databases)));
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                checks.Add(new("监测范围", "失败", ex is ConnectionFieldException ? ex.Message : Failure(ex, true), "database"));
                return Result();
            }
        }

        async Task<bool> Inspect(string label, string sql, Func<DbDataReader, string> describe, Func<DbDataReader, bool>? caution = null)
        {
            try
            {
                await using var cmd = db.CreateCommand();
                cmd.CommandText = oracle ? sql : Collectors.MonitorTag + sql;
                cmd.CommandTimeout = 6;
                await using var reader = await cmd.ExecuteReaderAsync(token);
                if (!await reader.ReadAsync(token)) throw new InvalidOperationException();
                bool partial = caution?.Invoke(reader) == true;
                checks.Add(new(label, partial ? "关注" : "通过", describe(reader)));
                return !partial;
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                checks.Add(new(label, "未取得", Failure(ex, connected: true)));
                return false;
            }
        }

        await Inspect("数据库标识", oracle
            ? "SELECT SYS_CONTEXT('USERENV','DB_NAME'), SYS_CONTEXT('USERENV','INSTANCE_NAME'), SYS_CONTEXT('USERENV','SERVICE_NAME') FROM dual"
            : "SELECT DB_NAME(), COALESCE(CONVERT(nvarchar(128),SERVERPROPERTY('InstanceName')),N'默认实例')",
            r => $"数据库 {r[0]}，实例 {r[1]}" + (oracle ? $"，当前会话服务 {r[2]}" : ""));
        await Inspect("会话可见性", oracle
            ? """
              SELECT COUNT(*), COUNT(CASE WHEN status='ACTIVE' THEN 1 END),
                     COUNT(CASE WHEN username=USER THEN 1 END)
              FROM v$session WHERE type='USER' AND sid<>TO_NUMBER(SYS_CONTEXT('USERENV','SID'))
              """
            : """
              SELECT COUNT(*),COUNT(CASE WHEN status='running' THEN 1 END),
                     COUNT(CASE WHEN login_name=ORIGINAL_LOGIN() THEN 1 END)
              FROM sys.dm_exec_sessions WHERE is_user_process=1 AND session_id<>@@SPID
              """,
            r => Convert.ToInt32(r[0]) == 0 ? "未见其他会话，请核对跨会话权限。" : $"其他用户会话 {r[0]}，其中活动 {r[1]}，同账号 {r[2]}",
            r => Convert.ToInt32(r[0]) == 0);

        var details = await Inspect("SQL 明细权限", oracle
            ? "SELECT COUNT(sql_text) FROM v$sql WHERE 1=0"
            : "SELECT COUNT_BIG(text) FROM sys.dm_exec_sql_text(NULL) WHERE 1=0",
            _ => oracle ? "V$SQL 可读" : "sys.dm_exec_sql_text 可读");

        try
        {
            snapshot = await Collectors.Snapshot(db, warn, token, detailsEnabled: details, databases: databases);
            var summary = snapshot.Summarize(warn);
            checks.Add(new("请求快照", "通过", $"活动 {summary.Active}，长请求 {summary.Slow}，被阻塞 {summary.Blocked}"));
            if (snapshot.RecentSql is { } recent)
                checks.Add(new("最近已完成 SQL", recent.Warning == null ? "通过" : "关注",
                    recent.Warning ?? $"最近 60 秒内启动且已完成的缓存语句 {recent.Rows.Length} 条（最多 20 条），不计入活动请求。"));
            if (snapshot.Warning != null) checks.Add(new("扩展指标", "关注", snapshot.Warning));
            if (oracle) checks.Add(new("资源采样", snapshot.HostCpu == null ? "关注" : "通过", $"主机 CPU {snapshot.HostCpu?.ToString("0.0") ?? "—"}%，Oracle 分配 {snapshot.OracleAllocatedGb?.ToString("0.00") ?? "—"} GB，主机总内存 {snapshot.HostTotalGb?.ToString("0.00") ?? "—"} GB"));
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            checks.Add(new("请求快照", "未取得", Failure(ex, connected: true)));
        }

        if (oracle)
        {
            await Inspect("当前用户对象", """
                SELECT COUNT(CASE WHEN object_type='TABLE' THEN 1 END),
                       COUNT(CASE WHEN object_type='VIEW' THEN 1 END),
                       COUNT(CASE WHEN object_type='INDEX' THEN 1 END),
                       COUNT(CASE WHEN status='INVALID' THEN 1 END)
                FROM user_objects
                """, r => $"表 {r[0]}，视图 {r[1]}，索引 {r[2]}，无效对象 {r[3]}。无效对象需结合编译错误核查。",
                r => Convert.ToInt32(r[3]) > 0);
            await Inspect("索引与统计信息", """
                SELECT (SELECT COUNT(*) FROM user_indexes WHERE status='UNUSABLE'),
                       (SELECT COUNT(*) FROM user_tables WHERE last_analyzed IS NULL)
                FROM dual
                """, r => $"不可用索引 {r[0]}，无最近统计时间的表 {r[1]}。请 DBA 核对业务相关性。", r => Convert.ToInt32(r[0]) + Convert.ToInt32(r[1]) > 0);
        }
        else
        {
            await Inspect("连接库对象", "SELECT (SELECT COUNT(*) FROM sys.tables),(SELECT COUNT(*) FROM sys.views),(SELECT COUNT(*) FROM sys.indexes WHERE index_id>0 AND is_disabled=1)",
                r => $"表 {r[0]}，视图 {r[1]}，禁用索引 {r[2]}", r => Convert.ToInt32(r[2]) > 0);
        }
        return Result();

        ProbeResult Result()
        {
            var at = snapshot?.At ?? Sampler.Now;
            return new(name, engine, at, checks, MarkdownReport.Probe(name, engine, checks, at, snapshot, warn));
        }
    }
}
