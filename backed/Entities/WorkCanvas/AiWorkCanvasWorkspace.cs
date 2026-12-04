using SqlSugar;

namespace AiAgent.Backend.Entities.WorkCanvas;

[SugarTable("ai_work_canvas_workspace")]
public sealed class AiWorkCanvasWorkspace
{
    [SugarColumn(IsPrimaryKey = true, Length = 128)] public string CommandId { get; set; } = "";
    [SugarColumn(Length = 64)] public string RunId { get; set; } = "";
    [SugarColumn(Length = 64)] public string UserId { get; set; } = "";
    [SugarColumn(Length = 64)] public string SessionId { get; set; } = "";
    public long ProjectId { get; set; }
    public long RepositoryId { get; set; }
    [SugarColumn(Length = 64)] public string BaseHead { get; set; } = "";
    [SugarColumn(Length = 64)] public string Fingerprint { get; set; } = "";
    [SugarColumn(IsNullable = true)] public long? ChangeSetId { get; set; }
    [SugarColumn(Length = 32, IsNullable = true)] public string? DeliveryCheckoutId { get; set; }
    [SugarColumn(Length = 64, IsNullable = true)] public string? DeliveryCommit { get; set; }
    [SugarColumn(Length = 64, IsNullable = true)] public string? DeliveryRemoteFingerprint { get; set; }
}
