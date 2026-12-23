using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Admin;
using AiAgent.Backend.Services.PerformanceMonitor;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace AiAgent.Backend.Tests.PerformanceMonitor;

public sealed class PerformanceMonitorHttpTests
{
    private sealed class ProjectAccess : IProjectAccessService
    {
        public bool CanAccess(AuthenticatedUser user, long projectId) => projectId == 7 || user.IsAdministrator && projectId == 8;
        public List<long> GetAccessibleProjectIds(AuthenticatedUser user) => user.IsAdministrator ? [7, 8] : [7];
    }

    [Fact]
    public void PauseCancelsInflightSampleSurvivesReopenAndRejectsStaleWrites()
    {
        var directory = Directory.CreateTempSubdirectory("aiagent-sampling-test-");
        try
        {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions
            {
                Args = [], ContentRootPath = directory.FullName, EnvironmentName = "Testing"
            });
            builder.Configuration.Sources.Clear();
            var item = new Target("fixture", "Fixture", "SQL Server", "", ProjectId: 7, Databases: ["a", "b"]);
            using (var storage = new Storage(builder.Configuration, builder.Environment))
            {
                storage.SaveTarget(item, "protected-fixture", true, null);
                var active = Assert.Single(storage.Schedule().Active);
                using var token = new CancellationTokenSource();
                Assert.True(storage.BeginSample(item.Id, token));
                using var diagnosis = new CancellationTokenSource();
                Assert.NotNull(storage.BeginDiagnosis(item.Id,diagnosis,_ => true).Secret);
                Assert.Null(storage.BeginDiagnosis(item.Id,token,_ => true).Secret);
                Assert.True(storage.SetPaused(item.Id, true)!.Paused);
                Assert.True(diagnosis.IsCancellationRequested);
                storage.EndDiagnosis(item.Id,diagnosis);
                Assert.True(token.IsCancellationRequested);
                Assert.False(storage.Publish(active, new Frame(12, [])));
                storage.EndSample(item.Id);
                Assert.False(storage.BeginSample(item.Id, token));
                Assert.Empty(storage.Schedule().Active);
                Assert.False(storage.BeginSample(item.Id, token));
                var edit = storage.SaveTarget(item with { Warn = 5 }, "updated-fixture", false, "protected-fixture");
                Assert.True(edit!.Paused);
                Assert.Null(storage.SaveTarget(item, "stale", false, "protected-fixture"));
            }
            using var reopened = new Storage(builder.Configuration, builder.Environment);
            Assert.Empty(reopened.Schedule().Active);
            Assert.Null(reopened.Primary.Snapshot(item.Id, 12));
            Assert.False(reopened.SetPaused(item.Id, false)!.Paused);
            var resumed = Assert.Single(reopened.Schedule().Active);
            Assert.Equal(item.Databases, resumed.Databases);
            Assert.Equal(5, resumed.Warn);
            Assert.Equal("updated-fixture", reopened.Primary.Secret(resumed.Id));
            using var next = new CancellationTokenSource();
            Assert.True(reopened.BeginSample(item.Id, next));
            Assert.True(reopened.Publish(resumed, new Frame(Sampler.Now, [])));
            reopened.EndSample(item.Id);
        }
        finally { directory.Delete(recursive: true); }
    }

    [Fact]
    public async Task ImportsLogsAndExportsOriginalSqlWithPlatformRolesAndAnIndependentProbeKey()
    {
        var directory = Directory.CreateTempSubdirectory("aiagent-monitor-test-");
        try
        {
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions
            {
                Args = [], ContentRootPath = directory.FullName, EnvironmentName = "Testing"
            });
            builder.Configuration.Sources.Clear();
            builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["PerformanceMonitor:Storage"] = "sqlite",
                ["PerformanceMonitor:ProbeKey"] = "fixture-probe-key"
            });
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            builder.Services.AddSingleton<IDataProtectionProvider, EphemeralDataProtectionProvider>();
            builder.Services.AddSingleton<IProjectAccessService, ProjectAccess>();
            builder.Services.AddPerformanceMonitor();
            await using var app = builder.Build();
            app.Use(async (context, next) =>
            {
                if (PerformanceMonitorEndpoints.IsProbeUpload(context.Request))
                {
                    if (!PerformanceMonitorEndpoints.CanIngestProbe(context)) { context.Response.StatusCode = 401; return; }
                }
                else if (context.Request.Headers["X-Test-Role"].ToString() is "admin" or "user" or "customer")
                {
                    var role = context.Request.Headers["X-Test-Role"].ToString();
                    context.Features.Set(new AuthenticatedUser(role, role, role));
                }
                await next();
            });
            app.MapPerformanceMonitor();
            await app.StartAsync();
            var address = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single());
            using var client = new HttpClient(new HttpClientHandler { UseProxy = false }) { BaseAddress = address };

            const string root = PerformanceMonitorEndpoints.Route;
            Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync(root + "/targets")).StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, (await client.PostAsJsonAsync(root + "/host", new { })).StatusCode);
            client.DefaultRequestHeaders.Add("X-Test-Role", "customer");
            Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync(root + "/targets")).StatusCode);

            var now = Sampler.Now;
            const string sql = "SELECT fixture_value FROM fixture_table";
            var input = $$"""{"at":{{now}},"level":"WARN","durationMs":45000,"sql":"{{sql}}"}""";
            const string upload = root + "/diagnostics/upload?source=fixture&kind=database";
            client.DefaultRequestHeaders.Remove("X-Test-Role");
            client.DefaultRequestHeaders.Add("X-Test-Role", "user");
            using var denied = await client.PostAsync(upload, new StringContent(input, Encoding.UTF8, "application/octet-stream"));
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);

            client.DefaultRequestHeaders.Remove("X-Test-Role");
            client.DefaultRequestHeaders.Add("X-Test-Role", "admin");
            var invalid = new ConnectionInput("测试实例", "SQL Server", "127.0.0.1", 1, "fixture",
                "fixture-reader", "fixture-password", "公司ai服务器", 30, 120);
            foreach (var action in new[] { "test", "probe", "add" })
            {
                using var bad = await client.PostAsJsonAsync(root + "/targets/" + action, invalid);
                Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
                var problem = await bad.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>();
                Assert.Equal("validation", problem.GetProperty("stage").GetString());
                Assert.Equal("hostId", problem.GetProperty("field").GetString());
                Assert.Contains("探针主机 ID", problem.GetProperty("message").GetString());
            }

            var storage = app.Services.GetRequiredService<Storage>();
            var secrets = app.Services.GetRequiredService<MonitorSecrets>();
            if (Environment.GetEnvironmentVariable("AIAGENT_DBA_TEST_INSTANCE") is { Length: > 0 } dbInstance)
            {
                Assert.Matches("^AiAgentDbaCheck[0-9]+$",dbInstance);
                var fixture = new Target("sql-evidence","Isolated SQL","SQL Server","",ProjectId:7,Databases:["DbaFixture"]);
                storage.Primary.Add(fixture,secrets.Protect($@"Server=(localdb)\{dbInstance};Integrated Security=true;Encrypt=false;Initial Catalog=DbaFixture"));
                try
                {
                    using var actual = await client.PostAsJsonAsync(root + "/diagnostics/dba",new {targetId=fixture.Id,database="DbaFixture"});
                    actual.EnsureSuccessStatusCode();
                    var dbaReport = await actual.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>();
                    Assert.True(dbaReport.GetProperty("queries").GetArrayLength()>0);
                    Assert.True(dbaReport.GetProperty("slow").GetArrayLength()>0);
                    Assert.True(dbaReport.GetProperty("deadlocks")[0].GetProperty("edges").GetArrayLength()>=2);
                    Assert.DoesNotContain(dbInstance, dbaReport.ToString());
                }
                finally { storage.RemoveTarget(fixture.Id); }
            }
            var valid = invalid with { HostId = "", ProjectId = 7, Databases = ["fixture", "other"] };
            var saved = new Target("one", "数据库", "SQL Server", "", ProjectId: 7, Databases: valid.Databases, Paused: true);
            storage.Primary.Add(saved, secrets.Protect(valid.Build()));
            storage.Primary.Add(saved with { Id = "hidden", ProjectId = 8 }, secrets.Protect(valid.Build()));
            var edit = await client.GetFromJsonAsync<ConnectionInput>(root + "/targets/one/edit");
            Assert.Empty(edit!.Password);
            Assert.Equal(valid.Databases, edit.Databases);
            Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync(root + "/targets/databases", valid with { ProjectId = 99 })).StatusCode);
            var move = await client.PostAsJsonAsync(root + "/targets/update?id=one", edit with { ProjectId = 8 });
            Assert.Equal("projectId", (await move.Content.ReadFromJsonAsync<ConnectionFailure>())!.Field);
            Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync(root + "/targets/one/sampling", new { })).StatusCode);
            var unsafeReuse = edit with { Address = "192.0.2.44" };
            var response = await client.PostAsJsonAsync(root + "/targets/databases?id=one", unsafeReuse);
            Assert.Equal("password", (await response.Content.ReadFromJsonAsync<ConnectionFailure>())!.Field);
            client.DefaultRequestHeaders.Remove("X-Test-Role");
            client.DefaultRequestHeaders.Add("X-Test-Role", "user");
            Assert.Equal("one", Assert.Single((await client.GetFromJsonAsync<Target[]>(root + "/targets"))!).Id);
            Assert.Equal(HttpStatusCode.Forbidden, (await client.PutAsJsonAsync(root + "/targets/one/sampling", new { paused = false })).StatusCode);
            Assert.False((await client.GetAsync(root + "/window?id=hidden&minutes=5")).IsSuccessStatusCode);
            Assert.False((await client.GetAsync(root + "/minutes?id=hidden")).IsSuccessStatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync(root + "/diagnostics/dba", new { targetId="one", analyze=true })).StatusCode);
            Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync(root + "/diagnostics/dba", new { targetId="one" })).StatusCode);
            var hidden = new { from = now - 30, to = now, targetId = "hidden", minSeconds = 1 };
            foreach (var path in new[] { "query", "export?format=md", "period", "dba" })
                Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync(root + "/diagnostics/" + path, hidden)).StatusCode);

            client.DefaultRequestHeaders.Remove("X-Test-Role");
            client.DefaultRequestHeaders.Add("X-Test-Role", "admin");
            var start = await client.PutAsJsonAsync(root + "/targets/one/sampling", new { paused = false });
            Assert.False((await start.Content.ReadFromJsonAsync<Target>())!.Paused);
            Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync(root + "/diagnostics/dba", new { targetId="one", database="outside" })).StatusCode);
            // Synthetic unreachable endpoint yields one failure frame, proving the worker was awakened.
            for (var i = 0; i < 120 && storage.Primary.Snapshot("one", Sampler.Now) == null; i++) await Task.Delay(100);
            var frame = storage.Primary.Snapshot("one", Sampler.Now);
            Assert.NotNull(frame);
            var stop = await client.PutAsJsonAsync(root + "/targets/one/sampling", new { paused = true });
            Assert.True((await stop.Content.ReadFromJsonAsync<Target>())!.Paused);
            storage.ChangeInterval(2);
            await Task.Delay(4500);
            Assert.Equal(frame.At, storage.Primary.Snapshot("one", Sampler.Now)!.At);
            Assert.True(storage.Primary.Targets().Single(t => t.Id == "one").Paused);
            Assert.Equal(valid.Build(), secrets.Unprotect(storage.Primary.Secret("one")));

            using var content = new ByteArrayContent(Encoding.UTF8.GetBytes(input));
            content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/octet-stream");
            using var imported = await client.PostAsync(upload, content);
            Assert.True(imported.IsSuccessStatusCode, await imported.Content.ReadAsStringAsync());

            client.DefaultRequestHeaders.Remove("X-Test-Role");
            client.DefaultRequestHeaders.Add("X-Test-Role", "user");
            var filter = new { from = now - 15, to = now + 5, source = "database/fixture", minSeconds = 30 };
            using var report = await client.PostAsJsonAsync(root + "/diagnostics/export?format=md", filter);
            Assert.True(report.IsSuccessStatusCode, await report.Content.ReadAsStringAsync());
            Assert.Equal("text/markdown", report.Content.Headers.ContentType?.MediaType);
            Assert.Contains(sql, await report.Content.ReadAsStringAsync());
            // These statements finished between snapshots. Reusing the same cache read must not multiply them.
            var completed = new CompletedSql("fixture", "SELECT cached_only FROM orders", now - 50, 4.25, 1.1, 16, 120, false);
            var cache = new RecentSql(now - 45, [completed, completed with { Database = "other", Truncated = true },
                completed with { StartedAt = now - 70, Sql = "SELECT outside_range" }]);
            storage.Primary.Append(saved, new(now - 45, [], RecentSql: cache));
            storage.Primary.Append(saved, new(now - 40, [], RecentSql: cache));
            storage.Primary.Append(saved, new(now - 30, [], RecentSql: new(now - 30, [
                completed with { StartedAt = now - 32, Executions = 123, ElapsedMs = 2.5 }])));
            storage.Primary.Append(saved, new(now - 15, [], RecentSql: new(now - 15, [], "SQL Server 195")));
            var range = new DiagnosticFilter(now - 60, now - 10, "one", null, null, 5);
            using var query = await client.PostAsJsonAsync(root + "/diagnostics/query", range);
            query.EnsureSuccessStatusCode();
            var json = await query.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>();
            var result = json.GetProperty("result");
            Assert.Empty(result.GetProperty("slow").EnumerateArray());
            var groups = result.GetProperty("groups").EnumerateArray().ToArray();
            Assert.Equal(2, groups.Length);
            var cached = Assert.Single(groups, g => g.GetProperty("source").GetString()!.EndsWith("/ fixture"));
            Assert.Equal(0, cached.GetProperty("observed").GetInt32());
            Assert.Equal(2, cached.GetProperty("samples").GetInt32());
            Assert.Equal(123, cached.GetProperty("executions").GetInt64());
            Assert.Equal(4.25, cached.GetProperty("cache").GetProperty("peakMs").GetDouble());
            Assert.Equal(2.5, cached.GetProperty("cache").GetProperty("elapsedMs").GetDouble());
            Assert.Equal(1, result.GetProperty("cacheFailures").GetInt32());
            Assert.DoesNotContain("cached_only", json.GetProperty("brief").GetString());
            using var history = await client.PostAsJsonAsync(root + "/diagnostics/export?format=md", range);
            history.EnsureSuccessStatusCode();
            var md = await history.Content.ReadAsStringAsync();
            Assert.Contains("已完成 SQL", md);
            Assert.Contains("已截断", md);
            Assert.Contains(completed.Sql, md);
            Assert.DoesNotContain("outside_range", md);
            Assert.Equal(HttpStatusCode.Forbidden, (await client.PutAsJsonAsync(root + "/settings", new { seconds = 7 })).StatusCode);
            client.DefaultRequestHeaders.Remove("X-Test-Role");

            client.DefaultRequestHeaders.Add("X-Agent-Key", "fixture-probe-key");
            var host = new HostSample("fixture-host", now, 5, 20, 4, 2, [], []);
            Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync(root + "/host", host)).StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync(root + "/hosts")).StatusCode);
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }
}
