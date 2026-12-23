using System.Net.Http.Headers;
using System.Text.Json;

namespace AiAgent.Backend.Services.PerformanceMonitor;

public sealed class AiReviewer(IHttpClientFactory factory, IConfiguration config)
{
    public bool Enabled => Uri.TryCreate(config["PerformanceMonitor:Ai:Endpoint"], UriKind.Absolute, out var uri)
        && (uri.Scheme == "https" || (uri.Scheme == "http" && uri.IsLoopback))
        && !string.IsNullOrWhiteSpace(config["PerformanceMonitor:Ai:Model"]);

    public async Task<string> Ask(Evidence evidence, string question, CancellationToken ct)
    {
        if (!Enabled) throw new InvalidDataException("尚未配置 AI 服务，可复制脱敏摘要交给 AI 协作。");
        if (string.IsNullOrWhiteSpace(question) || question.Length > 1500) throw new InvalidDataException("请填写 1 至 1500 字的问题。");
        return await Send(Report.Brief(evidence)+"\n"+question,ct);
    }

    internal Task<string> Diagnose(DbaEvidence evidence, CancellationToken ct) =>
        Send("根据脱敏 SQL Server 统计自动诊断，按优先级列出最多五项。每项引用证据编号（Q 查询、S 慢调用、M 索引、D1 死锁次数、I1 重复对数），说明置信度和验证步骤。耗时为毫秒。不可用项不能判断正常，样本不足时明确指出，不生成 DDL。\n" + evidence.Brief(),ct);

    async Task<string> Send(string prompt, CancellationToken ct)
    {
        if (!Enabled) throw new InvalidDataException("尚未配置 AI 服务。");
        using var client = factory.CreateClient("performance-monitor-diagnosis");
        if (config["PerformanceMonitor:Ai:Key"] is { Length: > 0 } key) client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", key);
        var body = new
        {
            model = config["PerformanceMonitor:Ai:Model"],
            messages = new[]{
            new { role="system",content="你是数据库性能分析助手。根据以下统计证据用中文回答。区分观测和推测，给出排查顺序。不要索要密码或建议执行破坏操作。"},
            new { role="user",content=prompt}
        }
        };
        try
        {
            using var response = await client.PostAsJsonAsync(config["PerformanceMonitor:Ai:Endpoint"], body, ct);
            response.EnsureSuccessStatusCode();
            var answer = await response.Content.ReadFromJsonAsync<JsonElement>(ct);
            return answer.GetProperty("choices")[0].GetProperty("message").GetProperty("content").GetString()
                ?? throw new InvalidDataException("模型未返回文本。");
        }
        catch (Exception) when (!ct.IsCancellationRequested)
        {
            throw new InvalidDataException("AI 服务未返回有效响应，请检查模型地址、认证和服务状态。");
        }
    }
}
