namespace AiAgent.Backend.Services.PerformanceMonitor;

public static class Demo
{
    public static readonly Target Target = new("demo", "MES 生产库", "SQL Server", "demo-host");
    static readonly (string App, string Sql)[] Statements =
    [
        ("MES.Report", "UPDATE WorkOrder SET CompletedQty = ? WHERE OrderId = ?"),
        ("MES.API", "INSERT INTO ProductionLog (OrderId, Qty) VALUES (?, ?)"),
        ("WMS.Sync", "SELECT MaterialId, StockQty FROM Inventory WHERE BatchNo = ?"),
        ("MES.Web", "SELECT TOP (?) * FROM WorkOrder WHERE LineId = ?"),
        ("ERP.Job", "EXEC usp_SyncProduction @Plant = ?"),
        ("MES.Report", "UPDATE ProductionTask SET Status = ? WHERE TaskId = ?"),
        ("BI.Service", "SELECT LineId, SUM(Qty) FROM ProductionLog GROUP BY LineId")
    ];

    public static void Sample(IStore store, long at, long anchor)
    {
        int phase = (int)(((at - anchor + 520) % 900 + 900) % 900);
        long start = at - phase;
        double x = phase / 5d;
        int Wave(double factor, double scale) => (int)Math.Round(Math.Sin(x * factor) * scale);
        var count = 34 + Wave(.15, 7) + Wave(.34, 4) + Wave(.91, 2) + Wave(1.82, 1) + Wave(.048, 5);
        int blocked = phase switch
        {
            >= 405 and < 740 => Math.Min(12, 1 + (phase - 405) / 10),
            >= 740 and < 780 => (780 - phase) / 4,
            >= 180 and < 235 => 3 + Wave(.41, 2),
            _ => 0
        };
        var rows = new List<RequestRow>();
        if (blocked > 0)
            rows.Add(new(87, $"87/{start}/{phase < 405}", "MES.Report", "空闲会话 · 未提交事务", "—", null, "", 0, 0, true, true));
        for (int i = 0; i < count + blocked; i++)
        {
            var (app, sql) = Statements[i % Statements.Length];
            bool waiting = i < blocked;
            var wait = waiting ? Math.Max(1, phase - (phase < 405 ? 179 : 424) - i * 8) : 0;
            var elapsed = waiting ? wait + 2 : i is 12 or 13 or 14 ? (phase + i * 73) % 183 : (phase + i * 7) % 28;
            var source = !waiting ? 0 : i is 4 or 5 ? 102 : 87;
            rows.Add(new(101 + i, $"{101 + i}/{at - elapsed}", app, sql, $"0x{1234123 + i % Statements.Length:X8}",
                elapsed, waiting ? i % 3 == 1 ? "LCK_M_S" : "LCK_M_X" : i % 4 == 0 ? "PAGEIOLATCH_SH" : "",
                wait, source, false, false, waiting ? 12 : elapsed * 45, waiting ? 201 : elapsed * 819));
        }
        double cpu = 36 + Wave(.17, 6) + Wave(.6, 3);
        var host = new HostSample(Target.HostId, at, 5, cpu, 12 + Wave(.1, 2), 3 + Wave(.29, 2),
            [new("sqlservr.exe", cpu * .67, 16104+Wave(.1,320), 2480, anchor-7200, 3276800, 65536),
             new("MES.Service.exe", 4+Wave(.4,2), 524, 5116, anchor-7200, 24576, 8192), new("System", 2, 87, 4)],
            [new("Ethernet 1", 24 + Wave(.25, 9), 46 + Wave(.4, 13))], 32);
        store.Append(Target, new(at, rows.ToArray()), host);
    }
}
