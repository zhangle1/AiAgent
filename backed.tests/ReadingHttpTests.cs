using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Reflection;
using UglyToad.PdfPig.Writer;
using AiAgent.Backend.Dtos.Reading;
using AiAgent.Backend.Services.Auth;
using AiAgent.Backend.Services.Reading;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.OpenApi.Models;

namespace AiAgent.Backend.Tests;

[Collection("Swagger metadata")]
public sealed class ReadingHttpTests
{
    [Fact]
    public async Task BookRoutesRequireLoginAndServeRangesAndPersonalProgress()
    {
        var root = Directory.CreateTempSubdirectory("aiagent-reading-");
        try
        {
            var assembly = typeof(ReadingAppService).Assembly;
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions
            {
                Args = [], ContentRootPath = root.FullName, EnvironmentName = "Testing", ApplicationName = assembly.FullName
            });
            builder.Configuration.Sources.Clear();
            builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["DataPath"] = root.FullName });
            builder.Inject();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            builder.Services.AddControllers().AddApplicationPart(assembly).AddDynamicApiControllers().AddControllersAsServices();
            builder.Services.AddSwaggerGen(options =>
            {
                options.SwaggerDoc("Settings", new OpenApiInfo { Title = "Settings", Version = "Settings" });
                options.SwaggerDoc("v1", new OpenApiInfo { Title = "Backend", Version = "v1" });
            });
            builder.Services.AddHttpContextAccessor();
            builder.Services.AddSingleton(DispatchProxy.Create<IAuthService, FeedbackHttpTests.TestAuth>());
            builder.Services.AddSingleton<ReadingStore>();
            await using var app = builder.Build();
            app.UseInject();
            app.MapControllers();
            await app.StartAsync();
            using var http = new HttpClient(new HttpClientHandler { UseProxy = false })
            {
                BaseAddress = new Uri(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single())
            };
            const string route = "/api/v1/reading/books";
            Assert.Equal(HttpStatusCode.Unauthorized, (await http.GetAsync(route)).StatusCode);
            http.DefaultRequestHeaders.Add("X-Test-User", "alice");
            using var form = new MultipartFormDataContent();
            form.Add(new StringContent("示例"), "title");
            form.Add(new StringContent("开发"), "category");
            var writer = new PdfDocumentBuilder();
            writer.AddPage(200, 300);
            var pdf = writer.Build();
            // Opt in to a real 300 MiB transfer without making every test run write hundreds of MiB.
            if (Environment.GetEnvironmentVariable("AIAGENT_TEST_LARGE_PDF") == "1")
            {
                const int limit = 300 * 1024 * 1024;
                Assert.Equal(limit, ReadingStore.MaxBytes);
                var file = new FileStream(Path.Combine(root.FullName, "large.pdf"), FileMode.CreateNew, FileAccess.ReadWrite);
                // PDF allows NUL whitespace between the trailer and the startxref marker.
                var marker = pdf.AsSpan().LastIndexOf("startxref"u8);
                Assert.True(marker > 0);
                file.Write(pdf, 0, marker);
                file.Position = limit - (pdf.Length - marker);
                file.Write(pdf, marker, pdf.Length - marker);
                file.Position = 0;
                form.Add(new StreamContent(file), "file", "book.pdf");
            }
            else form.Add(new ByteArrayContent(pdf), "file", "book.pdf");
            using var response = await http.PostAsync(route, form);
            response.EnsureSuccessStatusCode();
            var book = (await response.Content.ReadFromJsonAsync<ReadingBook>())!;
            var path = route + "/" + book.Id;
            using var range = new HttpRequestMessage(HttpMethod.Get, path + "/pdf");
            range.Headers.Range = new(0, 4);
            using var content = await http.SendAsync(range);
            Assert.Equal(HttpStatusCode.PartialContent, content.StatusCode);
            if (Environment.GetEnvironmentVariable("AIAGENT_TEST_LARGE_PDF") == "1")
                Assert.Equal(ReadingStore.MaxBytes, content.Content.Headers.ContentRange?.Length);
            Assert.Equal("%PDF-", await content.Content.ReadAsStringAsync());
            var update = new SaveReadingPosition(1, 0);
            Assert.Equal(HttpStatusCode.OK, (await http.PutAsJsonAsync(path + "/progress", update)).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict, (await http.PutAsJsonAsync(path + "/progress", update)).StatusCode);
            Assert.Equal(1, (await http.GetFromJsonAsync<ReadingBook>(path))!.Progress!.Page);
            http.DefaultRequestHeaders.Remove("X-Test-User");
            http.DefaultRequestHeaders.Add("X-Test-User", "bob");
            Assert.Null(Assert.Single((await http.GetFromJsonAsync<ReadingBook[]>(route))!).Progress);
            await app.StopAsync();
        }
        finally { root.Delete(recursive: true); }
    }
}
