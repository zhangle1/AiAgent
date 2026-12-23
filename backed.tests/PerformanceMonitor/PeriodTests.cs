using System.IO;
using AiAgent.Backend.Services.PerformanceMonitor;
using Xunit;

namespace AiAgent.Backend.Tests.PerformanceMonitor;

public class PeriodTests
{
    static readonly Target Db = new("id", "test", "Oracle", "");

    [Theory]
    [InlineData("year", "2024", 12, 8784)]
    [InlineData("month", "2024-02", 29, 696)]
    [InlineData("day", "2024-02-29", 24, 24)]
    public void Calendar(string unit, string date, int count, int hours)
    {
        var report = new PeriodAnalysis(Db, new(Db.Id, unit, date));
        report.Initialize();
        Assert.Equal(count, report.Buckets.Count);
        Assert.Equal(hours, report.Buckets.Sum(x => x.Hours));
        Assert.Equal(count, report.Buckets.Select(x => x.Label).Distinct().Count());
    }

    [Theory]
    [InlineData("day", "2026-02-29", 0, 24)]
    [InlineData("day", "2026-02-28", 8, 8)]
    [InlineData("day", "2026-02-28", 8, 25)]
    [InlineData("month", "2026-02", 1, 8)]
    [InlineData("week", "2026-02", 0, 24)]
    public void BadFilters(string period, string date, int from, int to)
    {
        Assert.Throws<InvalidDataException>(() => new PeriodRequest(Db.Id, period, date, "platform", from, to).Range());
    }

    [Fact]
    public void HalfOpenHoursKeepGapsDistinctFromZero()
    {
        using var store = new Store(":memory:");
        long start = DateTimeOffset.Parse("2026-03-01T09:00:00+08:00").ToUnixTimeSeconds();
        store.Append(Db, new(start - 1, []));
        store.Append(Db, new(start, [], "unavailable"));
        store.Append(Db, new(start + 3600, []));
        store.Append(Db, new(start + 3610, [new(1, "k", "x", "SELECT …", "a", 33, "io", 10, 2, false, false)]));
        store.Append(Db, new(start + 7200, []));
        store.Append(Db, new(start + 14400, []));
        store.Clean(start + 200 * 86400);
        var report = new PeriodAnalysis(Db, new(Db.Id, "day", "2026-03-01", "platform", 9, 13));
        report.Initialize();
        report.Platform(store, default);
        var b = report.Buckets;
        Assert.Equal(4, b.Count);
        Assert.Null(b[0].Blocked);
        Assert.Equal(1, b[0].Gaps);
        Assert.Equal(1, b[1].Covered);
        Assert.Equal(2, b[1].Samples);
        Assert.Equal(1, b[1].Slow);
        Assert.Equal(1, b[1].Blocked);
        Assert.Equal(10, b[1].Longest);
        Assert.Equal(0, b[2].Blocked);
        Assert.Null(b[3].Blocked);
        Assert.Contains("2026-03-01 10:00", report.Markdown);
        Assert.DoesNotContain("|2026-03-01 13:00|", report.Markdown);
    }

    [Fact]
    public void ValidWindowsAndUnfinishedSql()
    {
        var t = new DateTime(2026, 1, 1, 23, 0, 0);
        Assert.True(OracleHistory.Usable(t, t.AddHours(1)));
        Assert.False(OracleHistory.Usable(t, t.AddHours(1).AddSeconds(1)));
        Assert.False(OracleHistory.Usable(t, t));
        Assert.True(OracleHistory.Usable(t.Date, t.Date.AddMinutes(65)));
        Assert.False(OracleHistory.Usable(t.Date, t.Date.AddMinutes(66)));
        var report = new PeriodAnalysis(Db, new(Db.Id, "day", "2026-01-01", "awr"));
        report.Initialize();
        var x = new SqlCost("b", 10, 12, 0, 3, 20, 1, "IIS");
        Assert.Null(x.AvgMs);
        report.Rank([x, x with { SqlId = "a", Executions = 3 }]);
        Assert.Equal(7, report.Ranks.Count);
        Assert.Equal("a", report.Ranks[0].Rows.First().SqlId);
        Assert.Equal(2, report.Ranks[0].Rows.Length);
        Assert.Equal(4000m, Assert.Single(report.Ranks[4].Rows).AvgMs);
        Assert.Contains("累计耗时 Top 50", report.Markdown);
    }

    [Fact]
    public void OracleConnectionModeAndMarkdownEscaping()
    {
        var form = new ConnectionInput("DB", "Oracle", "localhost", 1521, "orcl", "abc", "123", "", 30, 120);
        Assert.Contains("SERVICE_NAME=orcl", form.Build());
        Assert.Contains("SID=orcl", (form with { OracleMode = "SID" }).Build());
        Assert.Equal("oracleMode", Assert.Throws<ConnectionFieldException>(() => (form with { OracleMode = "SID)" }).Build()).Field);
        var md = MarkdownReport.Probe("<script>", "Oracle", [new("x", "失败", "|![](https://example.org)\n# fake")], 1, null, 30);
        Assert.DoesNotContain("<script>", md);
        Assert.DoesNotContain("![", md);
        Assert.DoesNotContain("\n# fake", md);
    }
}
