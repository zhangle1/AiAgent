using System.Xml;
using AiAgent.Backend.Services.PerformanceMonitor;

namespace AiAgent.Backend.Tests.PerformanceMonitor;

public sealed class DbaDiagnosisTests
{
    [Fact]
    public void RestrictsEventsToSelectedDatabaseAndReportsTruncation()
    {
        static string Call(string db,string text) => $"""
          <event name="rpc_completed" timestamp="2026-01-01T00:00:00Z">
          <action name="database_name"><value>{db}</value></action>
          <data name="statement"><value>{text}</value></data>
          <data name="duration"><value>1500500</value></data></event>
          """;
        var report = new DbaEvidence();
        report.ReadEvents($"<RingBufferTarget truncated='1'>{Call("A","exec foo")}{Call("B","hidden")}{Call("A", Collectors.MonitorTag+"SELECT 1")}</RingBufferTarget>",false,5,"A",0);
        Assert.Equal(1500.5,Assert.Single(report.Slow).DurationMs);
        Assert.Equal("exec foo",report.Slow[0].Sql);
        Assert.True(report.Warnings.ContainsKey("slow"));
        Assert.Throws<XmlException>(() => report.ReadEvents("<unknown/>",false,5,"A",0));
        Assert.Throws<XmlException>(() => DbaEvidence.Parse("<!DOCTYPE x [<!ENTITY x 'unsafe'>]><x/>"));
    }

    [Fact]
    public void DbaDashRingAcceptsOnlyMatchingDatabaseId()
    {
        var report = new DbaEvidence();
        const string evt = """
          <event name="sql_batch_completed" timestamp="2026-01-01T00:00:00Z">
          <action name="database_id"><value>5</value></action>
          <data name="batch_text"><value>SELECT 1</value></data>
          <data name="duration"><value>1000000</value></data></event>
          """;
        var wrong = evt.Replace(">5<",">6<");
        var conflict = evt.Replace("</event>","<action name=\"database_name\"><value>other</value></action></event>");
        report.ReadEvents($"<RingBufferTarget>{evt}{wrong}{conflict}</RingBufferTarget>",false,5,"fixture",0);
        Assert.Equal("SELECT 1", Assert.Single(report.Slow).Sql);
    }

    [Fact]
    public void WaitEdgesPointToOwnersAndExcludeMixedGraphs()
    {
        const string graph = """
        <RingBufferTarget><event name="xml_deadlock_report" timestamp="2026-01-01T00:00:00Z"><data><value><deadlock>
          <victim-list><victimProcess id="a"/></victim-list>
          <process-list><process id="a" spid="52" currentdb="7"/><process id="b" spid="61" currentdb="7"/></process-list>
          <resource-list>
            <keylock dbid="7"><owner-list><owner id="a"/></owner-list><waiter-list><waiter id="b" mode="X"/></waiter-list></keylock>
            <pagelock dbid="7"><owner-list><owner id="b"/></owner-list><waiter-list><waiter id="a" mode="S"/></waiter-list></pagelock>
          </resource-list></deadlock></value></data></event></RingBufferTarget>
        """;
        var report = new DbaEvidence();
        report.ReadEvents(graph,true,7,"A",0);
        report.ReadEvents(graph.Replace("currentdb=\"7\"","currentdb=\"8\""),true,7,"A",0);
        report.ReadEvents(graph.Replace("dbid=\"7\"","dbid=\"8\""),true,7,"A",0);
        var cycle = Assert.Single(report.Deadlocks);
        Assert.Equal(52,Assert.Single(cycle.Victims));
        Assert.Equal(new LockEdge(61,52,"keylock","X"),cycle.Edges[0]);
        Assert.Equal(new LockEdge(52,61,"pagelock","S"),cycle.Edges[1]);
    }

    [Fact]
    public void NeverInventsBaselineWhenYesterdayIsMissing()
    {
        var q = new SqlBaseline(8,"select 1",10,200,0,null,[]);
        Assert.Null(q.ChangePercent);
        Assert.Equal(100,(q with { Yesterday = 70, YesterdayMs = 100 }).ChangePercent);
        Assert.Null((q with { Yesterday = 70, YesterdayMs = 0 }).ChangePercent);
    }

    [Fact]
    public async Task ReadPreseededDisposableLocalDbWhenProvided()
    {
        var instance = Environment.GetEnvironmentVariable("AIAGENT_DBA_TEST_INSTANCE");
        if (string.IsNullOrEmpty(instance)) return;
        Assert.Matches("^AiAgentDbaCheck[0-9]+$",instance);
        var report = await DbaDiagnosis.Read($@"Server=(localdb)\{instance};Integrated Security=true;Encrypt=False","DbaFixture",default);
        Assert.True(report.Warnings.Count==0, "DBA: "+string.Join(", ",report.Warnings.Values));
        Assert.Contains(report.Slow,r=>r.DurationMs>=1000 && r.Sql.Contains("WAITFOR"));
        Assert.Contains(report.Duplicates,r=>r.First=="d1" && r.Second=="d2");
        Assert.Contains(report.Missing,r=>r.Table.Contains("BigOrders"));
        Assert.Contains(report.Queries,q=>q.Plans.Count==2 && q.Plans.All(p=>p.Operators.Length>0));
        Assert.Contains(report.Deadlocks,d=>d.Victims.Length>0 && d.Edges.Length>=2);
    }
}
