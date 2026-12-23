using System.ComponentModel;
using AiAgent.Backend.Services.PerformanceMonitor;
using Microsoft.Data.SqlClient;
using Xunit;

namespace AiAgent.Backend.Tests.PerformanceMonitor;

public sealed class SqlServerConnectionTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("sql01.example.test")]
    public void UsesSystemTrustAndPreservesTheCertificateHostWhenEditing(string? certificateHost)
    {
        var input = new ConnectionInput("Fixture", "SQL Server", "192.0.2.10", 1433, "fixture",
            "reader", "fixture-password", "", 30, 120, CertificateHost: certificateHost);
        var connection = input.Build();
        var settings = new SqlConnectionStringBuilder(connection);
        Assert.Equal(SqlConnectionEncryptOption.Mandatory, settings.Encrypt);
        Assert.False(settings.TrustServerCertificate);
        Assert.Equal("tcp:192.0.2.10,1433", settings.DataSource);
        Assert.Equal(certificateHost ?? "", settings.HostNameInCertificate);

        var editor = ConnectionInput.Editor(new Target("fixture", "Fixture", "SQL Server", ""), connection);
        Assert.Equal(certificateHost ?? "", editor.CertificateHost);
        Assert.Empty(editor.Password);
        Assert.True(input.SameLogin(editor));
        Assert.False(input.SameLogin(editor with { CertificateHost = "sql02.example.test" }));
    }

    [Fact]
    public void ExplicitTrustKeepsEncryptionAndRequiresPasswordWhenToggled()
    {
        var input = new ConnectionInput("Fixture", "SQL Server", "192.0.2.10", 1433, "fixture",
            "reader", "fixture-password", "", 30, 120, CertificateHost: "sql01.example.test", TrustServerCertificate: true);
        var connection = input.Build();
        var settings = new SqlConnectionStringBuilder(connection);
        Assert.Equal(SqlConnectionEncryptOption.Mandatory, settings.Encrypt);
        Assert.True(settings.TrustServerCertificate);
        Assert.Empty(settings.HostNameInCertificate);

        var editor = ConnectionInput.Editor(new Target("fixture", "Fixture", "SQL Server", ""), connection);
        Assert.True(editor.TrustServerCertificate);
        Assert.Empty(editor.Password);
        Assert.True(input.SameLogin(editor));
        Assert.False(editor.SameLogin(editor with { TrustServerCertificate = false }));
    }

    [Fact]
    public void UntrustedCertificateIsReportedAsTlsWithoutTheDriverMessage()
    {
        var error = new Exception("Fixture connection failed",
            new Win32Exception(unchecked((int)0x80090325), "Password=fixture-secret"));
        var failure = DatabaseProbe.DescribeFailure(error);
        Assert.Equal("tls", failure.Stage);
        Assert.Contains("证书链不受信任", failure.Message);
        Assert.Contains("0x80090325", failure.Message);
        Assert.DoesNotContain("fixture-secret", failure.Message);
    }

    [Fact]
    public async Task PlanCacheReadsSelectedDatabasesAtCompatibility100()
    {
        if (Environment.GetEnvironmentVariable("AIAGENT_MONITOR_TEST_LOCALDB") is not { } instance) return;
        var server = new SqlConnectionStringBuilder
        {
            DataSource = $@"(localdb)\{instance}", IntegratedSecurity = true,
            InitialCatalog = "master", Encrypt = false, Pooling = false
        };
        await using var admin = new SqlConnection(server.ConnectionString);
        await admin.OpenAsync();
        var name = "MonitorCompat_" + Guid.NewGuid().ToString("N");
        await using var setup = admin.CreateCommand();
        setup.CommandText = $"CREATE DATABASE [{name}]";
        await setup.ExecuteNonQueryAsync();
        try
        {
            setup.CommandText = $"ALTER DATABASE [{name}] SET COMPATIBILITY_LEVEL = 100";
            await setup.ExecuteNonQueryAsync();
            server.InitialCatalog = name;
            await using var actor = new SqlConnection(server.ConnectionString);
            await actor.OpenAsync();
            var marker = "compat_fixture_" + Guid.NewGuid().ToString("N");
            await using var sql = actor.CreateCommand();
            sql.CommandText = $"SELECT COUNT_BIG(*) AS [{marker}] FROM sys.objects";
            // A single use can leave just a plan stub. Exercise the same cached statement again.
            await sql.ExecuteScalarAsync();
            await sql.ExecuteScalarAsync();

            var frame = await Collectors.Read("SQL Server", server.ConnectionString, 5,
                CancellationToken.None, databases: [name, "tempdb"]);
            Assert.NotNull(frame.RecentSql);
            Assert.Null(frame.RecentSql.Warning);
            Assert.Contains(frame.RecentSql.Rows, r => r.Database == name && r.Sql.Contains(marker));
            var other = await Collectors.Read("SQL Server", server.ConnectionString, 5,
                CancellationToken.None, databases: ["tempdb"]);
            Assert.Null(other.RecentSql!.Warning);
            Assert.DoesNotContain(other.RecentSql.Rows, r => r.Sql.Contains(marker));
            var probe = await DatabaseProbe.Run("fixture", "SQL Server", server.ConnectionString, 5,
                CancellationToken.None, [name]);
            Assert.Contains(marker, probe.Markdown);
        }
        finally
        {
            setup.CommandText = $"DROP DATABASE [{name}]";
            await setup.ExecuteNonQueryAsync();
        }
    }

    [Fact]
    public async Task ShortSqlBetweenSamplesIsVisibleWithoutInflatingActiveRequests()
    {
        if (Environment.GetEnvironmentVariable("AIAGENT_MONITOR_TEST_LOCALDB") is not { } instance) return;
        var connection = $@"Server=(localdb)\{instance};Integrated Security=true;Encrypt=false;Initial Catalog=master;Pooling=false";
        await using var monitor = new SqlConnection(connection);
        await monitor.OpenAsync();
        var before = await Collectors.Snapshot(monitor, 5, CancellationToken.None, databases: ["master"]);
        var marker = "short_fixture_" + Guid.NewGuid().ToString("N");
        await using (var actor = new SqlConnection(connection))
        {
            await actor.OpenAsync();
            await using var sql = actor.CreateCommand();
            sql.CommandText = $"SELECT COUNT_BIG(*) AS [{marker}] FROM sys.objects";
            // A single use can leave just a plan stub. Exercise the same cached statement again.
            await sql.ExecuteScalarAsync();
            await sql.ExecuteScalarAsync();
        }
        var internalMarker = "internal_" + Guid.NewGuid().ToString("N");
        await using (var ownQuery = monitor.CreateCommand())
        {
            ownQuery.CommandText = Collectors.MonitorTag + $"SELECT COUNT_BIG(*) AS [{internalMarker}] FROM sys.objects";
            await ownQuery.ExecuteScalarAsync();
        }
        var after = await Collectors.Read("SQL Server", connection, 5, CancellationToken.None, prior: before, databases: ["master"]);
        Assert.Equal(0, after.Summarize(5).Active);
        Assert.Null(after.RecentSql?.Warning);
        var cached = Assert.Single(after.RecentSql!.Rows, r => r.Sql.Contains(marker));
        Assert.Equal("master", cached.Database);
        Assert.True(cached.Executions > 0);
        Assert.DoesNotContain(after.RecentSql.Rows, r => r.Sql.Contains(internalMarker));
        var reuse = await Collectors.Read("SQL Server", connection, 5, CancellationToken.None,
            prior: after, databases: ["master"], recentInterval: 15);
        Assert.Same(after.RecentSql, reuse.RecentSql);
        var excluded = await Collectors.Read("SQL Server", connection, 5, CancellationToken.None,
            prior: after, databases: ["tempdb"], recentInterval: 15);
        Assert.DoesNotContain(excluded.RecentSql!.Rows, r => r.Sql.Contains(marker));
        using var store = new Store(":memory:");
        var target = new Target("fixture", "Fixture", "SQL Server", "", Databases: ["master"]);
        store.Add(target, "synthetic");
        store.Append(target, after);
        var window = store.Query(target, after.At, 15);
        Assert.Equal(0, Assert.Single(window.Points).Active);
        Assert.Contains(cached, window.Frame!.RecentSql!.Rows);
        var probe = await DatabaseProbe.Run("fixture", "SQL Server", connection, 5, CancellationToken.None, ["master"]);
        Assert.Contains(probe.Checks, c => c.Label == "最近已完成 SQL" && c.Status == "通过");
        Assert.Contains(marker, probe.Markdown);
    }

    [Fact]
    public async Task DiscoveryAndScopedSnapshotOnIsolatedLocalDb()
    {
        if (Environment.GetEnvironmentVariable("AIAGENT_MONITOR_TEST_LOCALDB") is not { } instance) return;
        var connection = $@"Server=(localdb)\{instance};Integrated Security=true;Encrypt=false;Initial Catalog=master";
        await using var db = new SqlConnection(connection);
        await db.OpenAsync();
        var databases = await SqlDatabaseScope.Discover(connection, CancellationToken.None);
        Assert.Contains("tempdb", databases);
        Assert.Contains("master", databases);
        await SqlDatabaseScope.Verify(db, ["master", "tempdb"], CancellationToken.None);
        await Assert.ThrowsAsync<ConnectionFieldException>(() =>
            SqlDatabaseScope.Verify(db, ["master", "not-found';--"], CancellationToken.None));

        await using var active = new SqlConnection(connection);
        await active.OpenAsync();
        await using var sql = active.CreateCommand();
        sql.CommandText = "WAITFOR DELAY '00:00:05'; SELECT 42 AS fixture;";
        var pending = sql.ExecuteNonQueryAsync();
        try
        {
            await Task.Delay(350);
            var included = await Collectors.Snapshot(db, 1, CancellationToken.None, databases: ["tempdb", "master"]);
            Assert.Contains(included.Rows, r => r.Sid == active.ServerProcessId && r.Database == "master");
            var excluded = await Collectors.Snapshot(db, 1, CancellationToken.None, databases: ["tempdb"]);
            Assert.DoesNotContain(excluded.Rows, r => r.Sid == active.ServerProcessId);
        }
        finally { await pending; }
    }

    [Fact]
    public void EditorPreservesProjectAndMultipleDatabasesWithoutThePassword()
    {
        var input = new ConnectionInput("Fixture", "SQL Server", "192.0.2.10", 1433, "销售 01", "reader",
            "fixture-password", "", 30, 120, ProjectId: 7, Databases: ["销售 01", "archive"]);
        var target = new Target("id", input.Name, input.Engine, "", ProjectId: 7, Databases: input.SelectedDatabases());
        var editor = ConnectionInput.Editor(target, input.Build());
        Assert.Equal(7, editor.ProjectId);
        Assert.Equal(input.Databases, editor.Databases);
        Assert.Empty(editor.Password);
        Assert.Equal("销售 01", new SqlConnectionStringBuilder(input.Build()).InitialCatalog);
        Assert.Throws<ConnectionFieldException>(() => (input with { Databases = [] }).Build());
        Assert.Throws<ConnectionFieldException>(() => (input with { Databases = ["销售 01", "销售 01"] }).Build());
        Assert.Throws<ConnectionFieldException>(() => (input with { Databases = ["archive"] }).Build());
    }

    [Fact]
    public void RejectsNonHostValuesInTheCertificateField()
    {
        var input = new ConnectionInput("Fixture", "SQL Server", "sql01.example.test", 1433, "fixture",
            "reader", "fixture-password", "", 30, 120, CertificateHost: "https://sql01.example.test");
        Assert.Equal("certificateHost", Assert.Throws<ConnectionFieldException>(() => input.Build()).Field);
    }
}
