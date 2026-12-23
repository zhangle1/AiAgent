using Microsoft.AspNetCore.Http.Features;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public static class DiagnosticEndpoints
{
    public static void MapDiagnostics(this RouteGroupBuilder monitor)
    {
        var api = monitor.MapGroup("/diagnostics");
        api.MapPost("/period", PeriodAnalysis.Query);
        api.MapPost("/dba", DbaDiagnosis.Run);
        api.AddEndpointFilter(async (ctx, next) =>
        {
            try { return await next(ctx); }
            catch (InvalidDataException ex) { return Results.BadRequest(ex.Message); }
            catch (System.Text.DecoderFallbackException) { return Results.BadRequest("请使用 UTF-8 编码。"); }
        });
        api.MapGet("/sources", (Storage storage, AiReviewer ai) => new
        {
            storage.Provider,
            hosts = storage.Primary.Sources(true),
            logs = storage.Primary.Sources(false),
            ai = ai.Enabled
        });
        api.MapPost("/upload", async Task<IResult> (HttpContext ctx, string source, string kind, Storage storage, CancellationToken ct) =>
        {
            if (!ctx.Request.HasJsonContentType() && ctx.Request.ContentType != "application/octet-stream")
                return Results.BadRequest("请以文件流上传。");
            const int limit = 8 * 1024 * 1024;
            if (ctx.Request.ContentLength is null or > limit) return Results.BadRequest("单个文件最大 8 MiB。");
            if (ctx.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } size) size.MaxRequestBodySize = limit;
            var batch = await LogReader.Parse(ctx.Request.Body, source, kind, ct);
            var added = storage.Primary.Import(batch);
            var times = batch.Logs.Select(l => l.At).Concat(batch.Hosts.Select(h => h.At)).ToArray();
            return Results.Ok(new { added, duplicates = times.Length - added, first = times.Min(), last = times.Max(), source = kind == "host" ? source : kind + "/" + source });
        }).AddEndpointFilter(PerformanceMonitorEndpoints.RequireAdministrator);
        api.MapPost("/query", (DiagnosticFilter f, DiagnosticService service, CancellationToken ct) =>
        {
            var result = service.Query(f, ct);
            return new { result, brief = Report.Brief(result) };
        });
        api.MapPost("/export", (DiagnosticFilter f, string format, DiagnosticService service, Storage storage, CancellationToken ct) =>
        {
            var name = $"{storage.PlatformName}-{f.From}-{f.To}";
            return format switch
            {
                "csv" => Results.File(Report.Csv(service.Query(f, ct)), "text/csv; charset=utf-8", name + "-sql.csv"),
                "md" => Results.File(System.Text.Encoding.UTF8.GetBytes(MarkdownReport.History(service.Query(f, ct))), "text/markdown; charset=utf-8", name + ".md"),
                "zip" => Results.File(Report.Zip(write => service.Query(f, ct, write)), "application/zip", name + ".zip"),
                _ => Results.BadRequest("仅支持 md、csv 和 zip。") as IResult
            };
        });
        api.MapPost("/ask", async (AskRequest req, DiagnosticService service, AiReviewer ai, CancellationToken ct) =>
            new { answer = await ai.Ask(service.Query(req.Filter, ct), req.Question, ct) }).AddEndpointFilter(PerformanceMonitorEndpoints.RequireAdministrator);
    }
}
