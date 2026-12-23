using System.IO;
using System.IO.Compression;
using AiAgent.Backend.Services.PerformanceMonitor;
using Xunit;

namespace AiAgent.Backend.Tests.PerformanceMonitor;

public class ExportTests
{
    const string Sql = "SELECT customer, '中文|原文' FROM orders WHERE code = 123";
    static RequestRow Sample => new(7, "same", "app", Sql, "ABC", 31, "io", 4, 3, false, false, SqlId: "1234567890abc", Executions: 865, MemoryMb: 40, CpuPercent: 73.5, Original: true);

    [Fact]
    public void MergeDoesNotMultiplyCachedCountersOrInventUnknownExecutions()
    {
        var group = new SqlSummary("1234567890abc", "source");
        group.Add(Sample, 100);
        group.Add(Sample with { Seconds = 36, MemoryMb = 77 }, 105);
        group.Add(Sample with { Key = "new", Sid = 12, CpuPercent = 88 }, 105);
        group.Add(Sample with { Reliable = false }, 110);
        Assert.Equal(865, group.Executions);
        Assert.Equal(4, group.Samples);
        Assert.Equal(2, group.Observed);
        Assert.Equal(1, group.Unidentified);
        Assert.Equal(36, group.MaxSeconds);
        Assert.Equal(88, group.PeakCpu);
        Assert.Equal(77, group.PeakMemoryMb);
    }

    [Fact]
    public void CatalogIsScopedToDatabaseAndOnlyFillsText()
    {
        using var c = new SqlCatalog();
        c.Resolve("t1", new(100, [Sample]));
        var old = new Frame(10, [Sample with { Original = false, Sql = "SELECT ?", Executions = null }]);
        Assert.False(c.Resolve("t2", old).Rows.Single().Original);
        var resolved = c.Resolve("t1", old).Rows.Single();
        Assert.True(resolved.Original);
        Assert.Equal(Sql, resolved.Sql);
        Assert.Null(resolved.Executions);
    }

    [Fact]
    public void ZipAndMarkdownContainOriginalsWithoutChangingAiBrief()
    {
        var group = new SqlSummary("1234567890abc", "source");
        group.Add(Sample, 100);
        Evidence data = new(new(100, 101, "t", null, null, 30), "db", 1, 0, 0, [], [], [new(100, "src", "WARN", "token=123", Sql: Sql, Raw: "abc token=123")]) { Groups = [group] };
        var bytes = Report.Zip(write => { write(new(100, [Sample])); return data; });
        using var archive = new ZipArchive(new MemoryStream(bytes));
        string Read(string name) { using var reader = new StreamReader(archive.GetEntry(name)!.Open()); return reader.ReadToEnd(); }
        foreach (var entry in new[] { "analysis.md", "sql-summary.csv", "database.csv", "logs.csv" }) Assert.Contains(Sql, Read(entry));
        Assert.Contains("abc token=123", Read("original.log"));
        Assert.DoesNotContain("orders", Report.Brief(data));
        Assert.DoesNotContain("token=", Report.Brief(data));
    }
}
