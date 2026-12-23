using AiAgent.Backend.Services.PerformanceMonitor;
using Microsoft.Data.SqlClient;
using Xunit;

namespace AiAgent.Backend.Tests.PerformanceMonitor;

public class MonitoringTests
{
    static RequestRow Row(int sid, int blocker, int seconds = 0) =>
        new(sid, sid.ToString(), "app", "SELECT …", "hash", seconds, "", 2, blocker, false, false);

    [Fact]
    public void ChainsIncludeIndirectWaitersAndHandleCyclesAndNegativeCodes()
    {
        var roots = Diagnosis.Trace([Row(1, 2), Row(2, 87), Row(3, 87), Row(4, -5), Row(5, 6), Row(6, 5)]);
        Assert.Equal(new Chain(87, 3, 2, false, null), roots[0]);
        Assert.Equal(new Chain(5, 2, 2, true, null), roots[1]);
        Assert.Equal(2, roots.Length);
    }

    [Fact]
    public void GapsDoNotCloseEventsAndThresholdRequiresConsecutiveSamples()
    {
        RequestRow[] rows = [Row(87, 0), .. Enumerable.Range(1, 5).Select(i => Row(i, 87, i == 1 ? 30 : 0))];
        Incident[] events = [];
        void Tick(Frame frame) => events = Diagnosis.Advance(events, frame, 30).ToArray();
        Tick(new(10, rows));
        Tick(new(15, rows));
        Assert.Equal(2, events.Length);
        Assert.All(events, i => { Assert.Equal(2, i.Hits); Assert.Equal(10, i.Start); });
        Tick(new(20, [], "timeout"));
        Assert.All(events, i => Assert.Equal("gap", i.Status));
        Tick(new(25, rows));
        Assert.All(events, i => Assert.Equal(1, i.Hits));
        Tick(new(30, []));
        Assert.All(events, i => Assert.Null(i.End));
        Tick(new(35, []));
        Assert.All(events, i => Assert.Equal(35, i.End));
    }

    [Fact]
    public void HistoricalFramesDoNotLeakFutureRecoveryAndMinutesKeepPeaks()
    {
        using var store = new Store(":memory:");
        var target = Demo.Target;
        store.Add(target, "demo");
        store.Append(target, new(60, [Row(5, 87, 60)]));
        store.Append(target, new(65, [Row(5, 87, 65), Row(6, 87)]));
        store.Append(target, new(70, [], "gap"));
        store.Append(target, new(75, []));
        store.Append(target, new(80, []));
        var old = store.Query(target, 60, 5);
        Assert.All(old.Events, e => { Assert.Null(e.End); Assert.Equal(1, e.Peak); });
        Assert.All(store.Query(target, 80, 5).Events, e => Assert.Equal(80, e.End));
        var minute = Assert.Single(store.Minutes(target.Id, 120));
        Assert.Equal(2, minute.Blocked);
        Assert.Equal(5, minute.Samples);
        Assert.Equal(1, minute.Gaps);
    }

    [Fact]
    public void ReplayMatchesLateReportsByTimeAndDeduplicates()
    {
        using var store = new Store(":memory:");
        var target = Demo.Target;
        store.Add(target, "demo");
        store.Append(target, new(100, [Row(42, 87)]));
        store.Append(target, new(115, []));
        HostSample sample = new(target.HostId, 99, 5, 40, 10, null, [], [new("eth0", 2, 80)]);
        store.SaveHost(sample);
        store.SaveHost(sample with { Cpu = 50 });
        store.SaveHost(sample with { HostId = "other", At = 100 });
        var result = store.Query(target, 120, 15);
        Assert.Equal(40, result.Points[0].Cpu);
        Assert.Equal(80, result.Points[0].Tx);
        Assert.Null(result.Host);
        Assert.Equal(42, store.Snapshot(target.Id, 100)!.Rows.Single().Sid);
        Assert.Single(result.Events);
    }

    [Fact]
    public void CpuRatesUseSessionIdentityAndDoNotBridgeResets()
    {
        var row = Row(7, 0) with { SessionKey = "s", Cpu = 100 };
        var old = new Frame(10, [row]);
        var current = new Frame(15, [row with { Key = "new", Cpu = 2100 }]);
        Assert.Equal(40, Collectors.Rates(current, old, true).Rows[0].CpuPercent);
        Assert.Null(Collectors.Rates(current, old).Rows[0].CpuPercent);
        Assert.Null(Collectors.Rates(current, old with { Error = "gap" }, true).Rows[0].CpuPercent);
        Assert.Null(Collectors.Rates(new(16, [row]), current, true).Rows[0].CpuPercent);
    }

    [Fact]
    public async Task LocalDbIdleBlocker()
    {
        if (Environment.GetEnvironmentVariable("GUANMAI_TEST_LOCALDB") != "1") return;
        const string cs = @"Server=(localdb)\GuanmaiVerify;Integrated Security=true;Encrypt=false;Initial Catalog=tempdb;Application Name=GuanmaiTest";
        await using var holder = new SqlConnection(cs);
        await using var waiter = new SqlConnection(cs);
        await holder.OpenAsync();
        await waiter.OpenAsync();
        await using var lockCmd = holder.CreateCommand();
        string table = "##gm_" + Guid.NewGuid().ToString("N");
        lockCmd.CommandText = $"CREATE TABLE {table}(id int); INSERT INTO {table} VALUES(1); BEGIN TRAN; UPDATE {table} SET id=2;";
        await lockCmd.ExecuteNonQueryAsync();
        await using var query = waiter.CreateCommand();
        query.CommandText = $"SELECT * FROM {table} WHERE id=123456";
        var waiting = query.ExecuteScalarAsync();
        try
        {
            await Task.Delay(1100);
            var frame = await Collectors.Read("SQL Server", cs, 1, CancellationToken.None, true);
            var root = Assert.Single(frame.Rows, x => x.Sid == holder.ServerProcessId);
            Assert.True(root.Idle && root.Transaction);
            var row = Assert.Single(frame.Rows, x => x.Sid == waiter.ServerProcessId);
            Assert.Equal(root.Sid, row.Blocker);
            Assert.True(row.Seconds >= 1);
            Assert.Contains(table, row.Sql);
            Assert.Contains("123456", row.Sql);
            Assert.True(row.Original);
            Assert.NotNull(row.MemoryMb);
            var next = await Collectors.Read("SQL Server", cs, 1, CancellationToken.None);
            Assert.Contains(next.Rows, x => x.Key == row.Key);
        }
        finally
        {
            lockCmd.CommandText = "ROLLBACK;";
            await lockCmd.ExecuteNonQueryAsync();
            await waiting;
            lockCmd.CommandText = $"DROP TABLE {table}";
            await lockCmd.ExecuteNonQueryAsync();
        }
        var after = await Collectors.Read("SQL Server", cs, 1, CancellationToken.None);
        Assert.DoesNotContain(after.Rows, r => r.Sid == waiter.ServerProcessId);
    }
}
