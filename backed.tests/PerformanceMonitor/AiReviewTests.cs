using System.Net;
using System.Net.Http;
using Microsoft.Extensions.Configuration;
using AiAgent.Backend.Services.PerformanceMonitor;
using Xunit;

namespace AiAgent.Backend.Tests.PerformanceMonitor;

public class AiReviewTests
{
    private sealed class MockModel : HttpMessageHandler, IHttpClientFactory
    {
        public string? Request { get; private set; }
        public HttpClient CreateClient(string name) => new(this, false);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Request = await request.Content!.ReadAsStringAsync(token);
            return new(HttpStatusCode.OK)
            {
                Content = new StringContent("""{"choices":[{"message":{"content":"Check waits."}}]}""",
                    System.Text.Encoding.UTF8,"application/json")
            };
        }
    }

    [Fact]
    public async Task DbaAnalyzesNumbersWithoutSqlNamesOrInstructions()
    {
        using var model = new MockModel();
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>
        {
            ["PerformanceMonitor:Ai:Endpoint"]="https://model.invalid/chat/completions",
            ["PerformanceMonitor:Ai:Model"]="mock"
        }).Build();
        var evidence = new DbaEvidence();
        evidence.Queries.Add(new(32,"privateSql",20,500,12,20,[new(7,32,300,DateTimeOffset.Now,false,["privateOperator"])]));
        evidence.Slow.Add(new(DateTimeOffset.Now,"rpc_completed",2000,32,"privateSql"));
        evidence.Missing.Add(new("privateTable","privateColumn","","",35,71,50));
        evidence.Duplicates.Add(new("privateTable","privateIndex","privateIndex2"));
        evidence.Warnings["deadlocks"] = "privateServer";
        evidence.Diagnose();
        Assert.Contains(evidence.Advice,a => a.Evidence.StartsWith("Q32"));
        Assert.Equal("Check waits.",await new AiReviewer(model,config).Diagnose(evidence,default));
        Assert.Contains("Q32",model.Request);
        Assert.DoesNotContain("private",model.Request);
    }

    [Fact]
    public async Task SendsOnlySummaryAndUserQuestion()
    {
        using var model = new MockModel();
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>
        {
            ["PerformanceMonitor:Ai:Endpoint"]="https://model.invalid/chat/completions",
            ["PerformanceMonitor:Ai:Model"]="mock"
        }).Build();
        var ai = new AiReviewer(model,config);
        Evidence e=new(new(10,20,null,"internal-host",null,30),"private-instance",1,0,2,
            [new("ABCD","internal-sql",1,10,15,45000,2,"",0,"-cmd","internal")],
            [new("internal-host",10,5,75,10,3,[new("internal-process",34,100,12)],[])],
            [new(10,"service","ERROR","raw-message")]);
        Assert.Equal("Check waits.",await ai.Ask(e,"question",default));
        Assert.Contains("question",model.Request);
        Assert.Contains("ABCD",model.Request);
        Assert.DoesNotContain("internal",model.Request);
        Assert.DoesNotContain("raw-message",model.Request);
        Assert.DoesNotContain("private-instance",model.Request);
    }
}
