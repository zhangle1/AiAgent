using System.Net.Http;
using System.Reflection;
using AiAgent.Backend.Services.Memory;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace AiAgent.Backend.Tests;

public sealed class StartupBackgroundWorkTests
{
    [Fact]
    public async Task HttpCanRespondWhileTheFirstMemoryScanIsWaitingOnItsDatabase()
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            Args = [], EnvironmentName = "Testing", ContentRootPath = System.IO.Path.GetTempPath()
        });
        builder.Configuration.Sources.Clear();
        builder.Configuration.AddInMemoryCollection();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var service = DispatchProxy.Create<IMemoryCandidateService, BlockingMemoryScan>();
        var scan = (BlockingMemoryScan)(object)service;
        builder.Services.AddSingleton(service);
        builder.Services.AddHostedService<MemoryCandidateHostedService>();
        await using var app = builder.Build();
        app.MapGet("/probe", () => "ready");

        var startup = Task.Run(() => app.StartAsync());
        try
        {
            await scan.Entered.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await startup.WaitAsync(TimeSpan.FromSeconds(2));
            var addresses = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!;
            using var client = new HttpClient(new HttpClientHandler { UseProxy = false });
            Assert.Equal("ready", await client.GetStringAsync(addresses.Addresses.Single() + "/probe"));
        }
        finally
        {
            scan.Release.TrySetResult();
            await startup;
            await app.StopAsync();
        }
    }

    public class BlockingMemoryScan : DispatchProxy
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        protected override object Invoke(MethodInfo? method, object?[]? args)
        {
            Assert.Equal(nameof(IMemoryCandidateService.ProcessIdleSessionsAsync), method?.Name);
            Entered.TrySetResult();
            Release.Task.GetAwaiter().GetResult();
            return Task.CompletedTask;
        }
    }
}
