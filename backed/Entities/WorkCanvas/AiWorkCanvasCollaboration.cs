using SqlSugar;

namespace AiAgent.Backend.Entities.WorkCanvas;

[SugarTable("ai_work_canvas_collaboration")]
[SugarIndex("ix_canvas_collaboration_history", nameof(UserId), OrderByType.Asc, nameof(CanvasId), OrderByType.Asc, nameof(CreatedAt), OrderByType.Desc)]
[SugarIndex("ix_canvas_collaboration_dispatch", nameof(Status), OrderByType.Asc)]
public sealed class AiWorkCanvasCollaboration
{
    [SugarColumn(IsPrimaryKey = true, Length = 64)] public string Id { get; set; } = "";
    [SugarColumn(Length = 64)] public string UserId { get; set; } = "";
    [SugarColumn(Length = 64)] public string CanvasId { get; set; } = "";
    [SugarColumn(Length = 32)] public string Status { get; set; } = "running";
    [SugarColumn(ColumnDataType = "nvarchar(max)")] public string PlanJson { get; set; } = "";
    public int Version { get; set; } = 1;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
