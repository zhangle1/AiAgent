using AiAgent.Backend.Dtos.ImageStudio;
using AiAgent.Backend.Services.Chat;
using SkiaSharp;

namespace AiAgent.Backend.Services.ImageStudio;

public sealed class DesignImageException(string message) : Exception(message);

public interface IStudioCodexClient
{
    Task<byte[]> CreateAsync(DesignImageRequest input, CancellationToken ct);
}

public sealed class StudioCodexClient(IConfiguration configuration, ICodexModelPolicyService models,
    IImageOcrPolicyService imagePolicy) : IStudioCodexClient
{
    private readonly SemaphoreSlim _slots = new(2, 2);

    public async Task<byte[]> CreateAsync(DesignImageRequest input, CancellationToken ct)
    {
        if (input.Reference != null && !imagePolicy.GetPolicy().NativeImageInputEnabled)
            throw new DesignImageException("管理员已关闭 Codex 原图输入，无法使用参考图。");
        CodexResolvedModel model;
        try { model = models.ResolveModel(input.CodexModelId, null); }
        catch (InvalidOperationException) { throw new DesignImageException("请选择管理员允许的内置 Codex 模型。"); }
        if (!model.IsBuiltin || model.ProfileName != null)
            throw new DesignImageException("生图仅支持内置 Codex 模型，请检查默认模型或在聊天中切换。");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromMinutes(4));
        if (!await _slots.WaitAsync(TimeSpan.FromSeconds(8), deadline.Token))
            throw new DesignImageException("Codex 正在处理其他图片，请稍后再试。");
        try
        {
            return await CodexChatService.GenerateStudioImageAsync(CodexAgentProviderDriver.ResolveCommand(configuration),
                model.AppServerModelId, input, deadline.Token);
        }
        catch (DesignImageException) { throw; }
        catch (OperationCanceledException) { throw; }
        catch (TimeoutException) { throw new DesignImageException("Codex 生图超时，请稍后重试。"); }
        catch (Exception) { throw new DesignImageException("Codex CLI 生图失败，请检查后端 CLI 版本、登录状态与可用额度。"); }
        finally { _slots.Release(); }
    }
}

public sealed class DesignImageGenerator(IStudioCodexClient codex)
{
    public async Task<DesignImagePlan> PlanAsync(DesignImageRequest input, CancellationToken ct)
    {
        ValidateRequest(input);
        if (input.Plan is not { Mode: "auto" or "layers", Available: >= 0 and <= 200, Canvas.Length: <= 12000 } context)
            throw new DesignImageException("请检查智能分层请求。");
        return StudioImagePlan.Parse(await codex.CreateAsync(input, ct), context);
    }

    private static void ValidateRequest(DesignImageRequest input)
    {
        if (string.IsNullOrWhiteSpace(input.Prompt) || input.Prompt.Length > 4000 ||
            input.Size is not ("1024x1024" or "1536x1024" or "1024x1536"))
            throw new DesignImageException("请检查画幅和提示词，最多 4000 字。");

        if (input.Provider != "codex") throw new DesignImageException("图像工作台仅启用 Codex CLI。");
        if (input.Reference != null) ValidateReference(input.Reference);
    }

    public async Task<byte[]> GenerateAsync(DesignImageRequest input, CancellationToken ct)
    {
        ValidateRequest(input);
        if (input.Plan != null) throw new DesignImageException("请单独请求分层方案。");
        var bytes = await codex.CreateAsync(input, ct);
        if (bytes.Length is 0 or > 12 * 1024 * 1024 || ImageType(bytes) != "png")
            throw new DesignImageException("Codex 未返回有效的 PNG 图片。");
        return bytes;
    }

    private static void ValidateReference(string src)
    {
        const string error = "参考图仅支持 8 MiB 以内的 PNG、JPEG、WebP 图片。";
        var comma = src.IndexOf(',');
        if (comma is < 1 or > 32 || src.Length > 11_184_850) throw new DesignImageException(error);
        byte[] bytes;
        try { bytes = Convert.FromBase64String(src[(comma + 1)..]); }
        catch (FormatException) { throw new DesignImageException(error); }
        var type = ImageType(bytes);
        if (type == "" || src[..comma] != $"data:image/{type};base64" || bytes.Length > 8 * 1024 * 1024)
            throw new DesignImageException(error);
    }

    private static string ImageType(byte[] bytes)
    {
        if (bytes.Length == 0) return "";
        using var data = SKData.CreateCopy(bytes);
        using var codec = SKCodec.Create(data);
        if (codec is null || codec.Info.Width is < 1 or > 8192 || codec.Info.Height is < 1 or > 8192 ||
            (long)codec.Info.Width * codec.Info.Height > 24_000_000) return "";
        return codec.EncodedFormat switch
        {
            SKEncodedImageFormat.Png => "png",
            SKEncodedImageFormat.Jpeg => "jpeg",
            SKEncodedImageFormat.Webp => "webp",
            _ => ""
        };
    }
}
