using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text.RegularExpressions;
using AiAgent.Backend.Services.Settings;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using Xunit.Abstractions;

namespace AiAgent.Backend.Tests;

public sealed class StartupSchemaTests(ITestOutputHelper output)
{
    [Fact]
    public void UnicodeMigrationTargetsMatchCodeFirstColumns()
    {
        var tables = typeof(ModelSchemaInitializer).Assembly.GetTypes()
            .Select(type => (Type: type, Table: type.GetCustomAttribute<SugarTable>()))
            .Where(entity => entity.Table is not null)
            .ToLookup(entity => entity.Table!.TableName, entity => entity.Type);

        var targets = Regex.Matches(LegacyUnicodeTextMigration.Sql, @"\(N'(ai_[a-z_]+)', N'([A-Za-z0-9]+)'\)");
        Assert.NotEmpty(targets);
        foreach (Match target in targets)
        {
            var entities = tables[target.Groups[1].Value];
            var properties = entities.SelectMany(type => type.GetProperties())
                .Select(property => (Property: property, Column: property.GetCustomAttribute<SugarColumn>()));
            var mapped = Assert.Single(properties, entry =>
                (entry.Column?.ColumnName ?? entry.Property.Name) == target.Groups[2].Value);
            Assert.Equal(typeof(string), mapped.Property.PropertyType);
            Assert.Equal("nvarchar", mapped.Column?.ColumnDataType);
        }
    }

    [Fact]
    public void WarmSnapshotRequiresAStillMatchingDatabaseCatalog()
    {
        var directory = Directory.CreateTempSubdirectory("aiagent-schema-fingerprint-");
        try
        {
            var fingerprint = new string('A', 64);
            var reads = 0;
            var unavailable = false;
            var snapshot = new StartupSchemaSnapshot(NullLogger.Instance, directory.FullName, () =>
            {
                reads++;
                return unavailable ? throw new OperationCanceledException() : fingerprint;
            });

            Assert.False(snapshot.MatchesCurrent());
            Assert.Equal(0, reads);
            snapshot.SaveCurrent();
            Assert.True(snapshot.MatchesCurrent());

            fingerprint = new string('B', 64);
            Assert.False(snapshot.MatchesCurrent());

            unavailable = true;
            snapshot.SaveCurrent();
            Assert.False(snapshot.MatchesCurrent());

            unavailable = false;
            fingerprint = new string('A', 64);
            var path = Path.Combine(directory.FullName, "data", "startup-schema.v1");
            File.WriteAllText(path, new string('0', 32) + ":" + fingerprint);
            Assert.False(snapshot.MatchesCurrent());
        }
        finally { directory.Delete(recursive: true); }
    }

    [Fact]
    public void IndexInitializationUsesOneRoundTripAndKeepsGuardedDefinitions()
    {
        var client = DispatchProxy.Create<ISqlSugarClient, SchemaClientProbe>();
        var adoType = typeof(ISqlSugarClient).GetProperty(nameof(ISqlSugarClient.Ado))!.PropertyType;
        var ado = DispatchProxy.Create(adoType, typeof(SchemaAdoProbe));
        ((SchemaClientProbe)(object)client).Ado = ado;
        var probe = (SchemaAdoProbe)ado;
        var initializer = new ModelSchemaInitializer(client, NullLogger<ModelSchemaInitializer>.Instance);

        var timer = Stopwatch.StartNew();
        typeof(ModelSchemaInitializer).GetMethod("EnsureIndexes", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(initializer, null);
        timer.Stop();

        var sql = string.Join("\n", probe.Statements);
        var guards = Regex.Matches(sql, "IF NOT EXISTS \\(SELECT 1 FROM sys.indexes").Count;
        var indexes = Regex.Matches(sql, "CREATE (?:UNIQUE )?INDEX").Count;
        output.WriteLine($"Index statements: {indexes}; database round trips: {probe.Statements.Count}; elapsed with synthetic 5ms round-trip latency: {timer.ElapsedMilliseconds}ms.");
        Assert.True(guards >= 40);
        Assert.Equal(guards, indexes);
        Assert.Contains("IX_ai_usage_record_User_Time", sql);
        Assert.Contains("UX_ai_git_account_User_Provider_Username", sql);
        Assert.Contains("WHERE IsDeleted = 0", sql);
        Assert.Single(probe.Statements);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void EntityGroupsUseOneTransactionEachAndStopOnFailure(bool failCanvas)
    {
        var client = DispatchProxy.Create<ISqlSugarClient, SchemaClientProbe>();
        var ado = DispatchProxy.Create<IAdo, SchemaAdoProbe>();
        var codeFirst = DispatchProxy.Create<ICodeFirst, SchemaCodeFirstProbe>();
        var clientProbe = (SchemaClientProbe)(object)client;
        var adoProbe = (SchemaAdoProbe)(object)ado;
        var codeFirstProbe = (SchemaCodeFirstProbe)(object)codeFirst;
        clientProbe.Ado = ado;
        clientProbe.CodeFirst = codeFirst;
        codeFirstProbe.Calls = adoProbe.Calls;
        codeFirstProbe.FailCanvas = failCanvas;
        clientProbe.BeforeSeed = () => throw new InvalidOperationException("seed reached");

        var initializer = new ModelSchemaInitializer(client, NullLogger<ModelSchemaInitializer>.Instance);
        var error = Assert.Throws<InvalidOperationException>(initializer.Initialize);
        Assert.Equal(failCanvas ? "canvas failure" : "seed reached", error.Message);

        var transactions = adoProbe.Calls.Where(call => call != "sql").ToArray();
        Assert.Equal(new[] { "begin", "entities", "commit", "begin", "canvas", failCanvas ? "rollback" : "commit" }, transactions);
        Assert.Equal(5, adoProbe.Calls.TakeWhile(call => call == "sql").Count());
        Assert.Equal(CodeProjectTextMigration.Sql, adoProbe.Statements[3]);
        Assert.Equal(LegacyUnicodeTextMigration.Sql, adoProbe.Statements[4]);
        if (!failCanvas)
        {
            var sql = Assert.Single(adoProbe.Statements, statement => statement.Contains("ADD Participants NVARCHAR(MAX) NULL"));
            Assert.Contains("IF COL_LENGTH(N'dbo.ai_bot_room', N'Participants') IS NULL", sql);
            Assert.Contains("IF COL_LENGTH(N'dbo.ai_bot_room', N'Inbox') IS NULL", sql);
            Assert.Contains("ADD Inbox NVARCHAR(MAX) NULL", sql);
            Assert.Contains("IF COL_LENGTH(N'dbo.ai_bot_entry', N'SenderId') IS NULL", sql);
            Assert.Contains("ADD SenderId VARCHAR(64) NULL", sql);
            Assert.Contains("IF COL_LENGTH(N'dbo.ai_bot_entry', N'Attachments') IS NULL", sql);
            Assert.Contains("ADD Attachments NVARCHAR(MAX) NULL", sql);
        }
        Assert.Equal(failCanvas ? "rollback" : "sql", adoProbe.Calls.Last());
    }

    public class SchemaClientProbe : DispatchProxy
    {
        public object? Ado { get; set; }
        public object? CodeFirst { get; set; }
        public Action? BeforeSeed { get; set; }
        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            if (method?.Name == "get_Ado") return Ado;
            if (method?.Name == "get_CodeFirst") return CodeFirst;
            if (method?.Name == "Queryable") BeforeSeed?.Invoke();
            throw new NotSupportedException(method?.Name);
        }
    }

    public class SchemaAdoProbe : DispatchProxy
    {
        public List<string> Statements { get; } = [];
        public List<string> Calls { get; } = [];
        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            switch (method?.Name)
            {
                case "BeginTran": Calls.Add("begin"); return null;
                case "CommitTran": Calls.Add("commit"); return null;
                case "RollbackTran": Calls.Add("rollback"); return null;
                case "ExecuteCommand": break;
                default: throw new NotSupportedException(method?.Name);
            }
            Calls.Add("sql");
            Statements.Add((string)args![0]!);
            Thread.Sleep(5);
            return 0;
        }
    }

    public class SchemaCodeFirstProbe : DispatchProxy
    {
        public List<string> Calls { get; set; } = [];
        public bool FailCanvas { get; set; }
        protected override object? Invoke(MethodInfo? method, object?[]? args)
        {
            if (method?.Name != "InitTables") throw new NotSupportedException(method?.Name);
            var types = Assert.IsType<Type[]>(args![0]);
            var canvas = types[0].Name == "AiWorkCanvas";
            Calls.Add(canvas ? "canvas" : "entities");
            if (canvas && FailCanvas) throw new InvalidOperationException("canvas failure");
            return null;
        }
    }
}
