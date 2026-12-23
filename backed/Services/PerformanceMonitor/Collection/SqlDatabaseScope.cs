using System.Data;
using System.Data.Common;
using Microsoft.Data.SqlClient;

namespace AiAgent.Backend.Services.PerformanceMonitor;

internal static class SqlDatabaseScope
{
    internal static string[] For(Target target, string connection) =>
        target.Databases is { Length: > 0 } names ? names : [new SqlConnectionStringBuilder(connection).InitialCatalog];

    internal static string[] Bind(DbCommand command, string[] names)
    {
        return names.Select((name, i) =>
        {
            var parameter = command.CreateParameter();
            parameter.ParameterName = $"@database{i}";
            parameter.DbType = DbType.String;
            parameter.Size = 128;
            parameter.Value = name;
            command.Parameters.Add(parameter);
            return parameter.ParameterName;
        }).ToArray();
    }

    internal static async Task<string[]> Discover(string connection, CancellationToken ct)
    {
        await using var db = new SqlConnection(connection);
        await db.OpenAsync(ct);
        await using var command = db.CreateCommand();
        command.CommandTimeout = 5;
        command.CommandText = Collectors.MonitorTag + """
            SELECT /* AiAgent:monitor */ name FROM sys.databases
            WHERE state = 0 AND HAS_DBACCESS(name) = 1
            ORDER BY CASE WHEN database_id <= 4 THEN 1 ELSE 0 END, name
            """;
        var names = new List<string>();
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct)) names.Add(reader.GetString(0));
        return names.ToArray();
    }

    internal static async Task Verify(DbConnection db, string[] names, CancellationToken ct)
    {
        await using var command = db.CreateCommand();
        command.CommandTimeout = 5;
        var parameters = Bind(command, names);
        command.CommandText = Collectors.MonitorTag + "SELECT /* AiAgent:monitor */ COUNT(*) FROM sys.databases WHERE state = 0 AND HAS_DBACCESS(name) = 1 AND name IN (" +
            string.Join(",", parameters) + ")";
        if (Convert.ToInt32(await command.ExecuteScalarAsync(ct)) != names.Length)
            throw new ConnectionFieldException("database", "所选库存在重复、已离线或无访问权限的数据库，请刷新库列表后重选。");
    }
}
