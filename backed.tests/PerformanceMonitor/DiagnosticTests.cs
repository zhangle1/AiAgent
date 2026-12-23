using System.IO;
using System.Text;
using System.IO.Compression;
using AiAgent.Backend.Services.PerformanceMonitor;
using Xunit;

namespace AiAgent.Backend.Tests.PerformanceMonitor;

public class DiagnosticTests
{
    static Task<LogBatch> Parse(string text, string kind = "database") => LogReader.Parse(
        new MemoryStream(Encoding.UTF8.GetBytes(text)), "test", kind, CancellationToken.None);

    [Fact]
    public async Task PreserveOriginalTextAndValidateRows()
    {
        var now = Sampler.Now;
        var input = $$"""
            {"at":{{now}},"level":"ERROR","message":"timeout password=credential","durationMs":45000,"sql":"SELECT secret FROM customer WHERE phone='123'"}
            {{Report.Time(now)}} WARN duration=38s UPDATE dbo.customer SET value=123
            """;
        var rows = (await Parse(input)).Logs;
        Assert.Equal(2, rows.Count);
        Assert.Contains("credential", rows[0].Message);
        Assert.Contains("customer", rows[1].Message);
        Assert.Equal("SELECT secret FROM customer WHERE phone='123'", rows[0].Sql);
        Assert.Equal(input.Split('\n')[0].TrimEnd(), rows[0].Raw);
        Assert.Equal(38000, rows[1].DurationMs);
        Assert.Equal(now, rows[1].At);
        await Assert.ThrowsAsync<InvalidDataException>(() => Parse(input + "\nmissing timestamp"));
        await Assert.ThrowsAsync<InvalidDataException>(() => Parse("{}", "host"));
    }

    [Fact]
    public void ZipSeparatesSourcesAndPreventsCsvFormulas()
    {
        Evidence e = new(new(10, 20, null, "test", null, 30), null, 0, 0, 0,
            [new("abcd", "=cmd", 1, 10, 15, 45000, 2, "", 0, "-cmd", "source")], [], []);
        var csv = Encoding.UTF8.GetString(Report.Csv(e));
        Assert.Contains("'=cmd", csv);
        Assert.Contains("'-cmd", csv);
        using var zip = new ZipArchive(new MemoryStream(Report.Zip(_ => e)));
        Assert.NotNull(zip.GetEntry("sql-summary.csv"));
        Assert.NotNull(zip.GetEntry("original.log"));
        Assert.DoesNotContain("=cmd", Report.Brief(e));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ImportAndReplay(bool server)
    {
        if (server && Environment.GetEnvironmentVariable("GUANMAI_TEST_STORAGE") != "1") return;
        using var store = server ? Store.SqlServer(@"Server=(localdb)\GuanmaiStorageTest;Database=GuanmaiStorageTest;Integrated Security=true;Encrypt=false") : new Store(":memory:");
        var id = Guid.NewGuid().ToString("N");
        var target = new Target(id, id, "SQL Server", id);
        store.Add(target, "encrypted");
        Assert.Contains(target, store.Targets());
        Assert.Equal("encrypted", store.Secret(id));
        var now = Sampler.Now;
        var batch = await Parse($$"""{"at":{{now}},"message":"timeout {{id}}","sql":"SELECT top 1 1","durationMs":31000}""");
        batch.Hosts.Add(new(id, now, 5, 20, 4, 2, [new("app", 12, 42, 1200)], [new("nic", 12, 18)]));
        Assert.Equal(2, store.Import(batch));
        Assert.Equal(0, store.Import(batch));
        Assert.NotEmpty(store.Sources(false));
        Assert.Contains(store.Sources(true), s => s.Id == id);
        Assert.Contains(store.Hosts(now), h => h.HostId == id);
        Assert.Single(store.HostHistory(id, now, now));
        Assert.Empty(store.HostHistory(id, now - 5, now - 1));
        Assert.NotEmpty(store.Logs("database/test", now, now));
        store.Append(target, new(now, [new(1, "abc", "app", "SELECT …", "abcd", 35, "LCK_M_X", 30, 86, false, false)]));
        store.Append(target, new(now + 5, []));
        store.Append(target, new(now + 10, []));
        var window = store.Query(target, now + 10, 5);
        Assert.Equal(3, window.Points.Length);
        Assert.Equal(2, window.Events.Length);
        Assert.Single(store.Snapshot(id, now)!.Rows);
        int count = 0;
        store.VisitFrames(id, now, now + 5, f => count++, default);
        Assert.Equal(2, count);
        Assert.NotEmpty(store.Minutes(id, now + 10));
        store.Audit("test", "local");
        store.Remove(id);
        store.Clean(now - 604800);
    }
}
