namespace AiAgent.Backend.Dtos.ImageStudio;

public sealed record DesignImageRequest(string Prompt, string Size, bool Transparent, string? Reference = null,
    string Provider = "codex", string? CodexModelId = null, DesignPlanContext? Plan = null);

public sealed record DesignPlanContext(string Mode, int Available, string Canvas, bool SeparateText);
public sealed record DesignImagePlan(string Intent, string Summary, string Style, DesignImagePart[] Layers);
public sealed record DesignImagePart(string Name, string Purpose, string Prompt, bool Transparent,
    double X, double Y, double W, double H);
