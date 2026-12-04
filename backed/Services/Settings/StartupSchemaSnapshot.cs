using System.Data.Common;
using Microsoft.Data.SqlClient;
using SqlSugar;

namespace AiAgent.Backend.Services.Settings;

internal sealed class StartupSchemaSnapshot(ILogger logger, string contentRoot, Func<string?> readFingerprint)
{
    private const int CatalogTimeoutSeconds = 2;
    private static readonly string BuildId = typeof(ModelSchemaInitializer).Module.ModuleVersionId.ToString("N");
    private readonly string _path = Path.Combine(contentRoot, "data", "startup-schema.v1");

    // Read SQL Server's actual catalog in one request. Object IDs and modification
    // times catch re-creation and DDL, while columns and indexes also detect drift
    // such as a dropped or disabled index. Application rows are never read here.
    private const string FingerprintSql = """
DECLARE @catalog NVARCHAR(MAX) = (
    SELECT CONVERT(NVARCHAR(128), SERVERPROPERTY('ServerName')) AS serverName, DB_NAME() AS databaseName,
           CONVERT(NVARCHAR(128), DATABASEPROPERTYEX(DB_NAME(), 'Collation')) AS collationName,
           SUSER_SNAME() AS loginName, USER_NAME() AS userName,
           (SELECT s.name AS schemaName, o.name, o.object_id, o.parent_object_id,
                   o.type, o.create_date, o.modify_date
            FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id
            WHERE o.is_ms_shipped = 0
            ORDER BY o.object_id FOR JSON PATH, INCLUDE_NULL_VALUES) AS objects,
           (SELECT c.object_id, c.column_id, c.name, c.user_type_id, c.system_type_id,
                   c.max_length, c.precision, c.scale, c.collation_name, c.is_nullable,
                   c.is_identity, c.is_computed, d.definition AS defaultDefinition,
                   computed.definition AS computedDefinition
            FROM sys.columns c JOIN sys.tables t ON t.object_id = c.object_id
            LEFT JOIN sys.default_constraints d ON d.object_id = c.default_object_id
            LEFT JOIN sys.computed_columns computed ON computed.object_id = c.object_id AND computed.column_id = c.column_id
            WHERE t.is_ms_shipped = 0
            ORDER BY c.object_id, c.column_id FOR JSON PATH, INCLUDE_NULL_VALUES) AS [columns],
           (SELECT i.object_id, i.index_id, i.name, i.type, i.is_unique, i.is_primary_key,
                   i.is_unique_constraint, i.is_disabled, i.filter_definition,
                   ic.index_column_id, ic.column_id, ic.key_ordinal, ic.is_descending_key, ic.is_included_column
            FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id
            LEFT JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
            WHERE t.is_ms_shipped = 0
            ORDER BY i.object_id, i.index_id, ic.index_column_id FOR JSON PATH, INCLUDE_NULL_VALUES) AS indexes
    FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES
);
SELECT CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', @catalog), 2);
""";

    public bool MatchesCurrent()
    {
        try
        {
            var file = new FileInfo(_path);
            if (!file.Exists || file.Length != BuildId.Length + 1 + 64) return false;
            var expected = File.ReadAllText(_path);
            return expected.StartsWith(BuildId + ":", StringComparison.Ordinal) && expected == Capture();
        }
        catch (Exception error) when (IsSnapshotError(error))
        {
            logger.LogDebug("Database startup schema fingerprint could not be verified ({ErrorType}).", error.GetType().Name);
            return false;
        }
    }

    public void SaveCurrent()
    {
        try
        {
            var snapshot = Capture();
            if (snapshot is null) return;
            Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
            var temporary = _path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temporary, snapshot);
                File.Move(temporary, _path, overwrite: true);
            }
            finally { File.Delete(temporary); }
        }
        catch (Exception error) when (IsSnapshotError(error))
        {
            logger.LogDebug("Database startup schema fingerprint could not be saved ({ErrorType}).", error.GetType().Name);
        }
    }

    private string? Capture()
    {
        var fingerprint = readFingerprint();
        return fingerprint is { Length: 64 } ? BuildId + ":" + fingerprint : null;
    }

    public static string? ReadSqlServerFingerprint(ISqlSugarClient db)
    {
        var config = db.CurrentConnectionConfig;
        if (config.DbType != DbType.SqlServer) return null;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(CatalogTimeoutSeconds));
        return QueryCatalogAsync(config.ConnectionString, timeout.Token).GetAwaiter().GetResult();
    }

    private static async Task<string?> QueryCatalogAsync(string connectionString, CancellationToken token)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync(token);
        await using var command = connection.CreateCommand();
        command.CommandText = FingerprintSql;
        command.CommandTimeout = CatalogTimeoutSeconds;
        return await command.ExecuteScalarAsync(token) as string;
    }

    private static bool IsSnapshotError(Exception error) =>
        error is IOException or UnauthorizedAccessException or DbException or SqlSugarException or OperationCanceledException;
}
