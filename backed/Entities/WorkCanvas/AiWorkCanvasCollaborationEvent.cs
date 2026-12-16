using SqlSugar;

namespace AiAgent.Backend.Entities.WorkCanvas;

[SugarTable("ai_work_canvas_collaboration_event")]
[SugarIndex("ix_canvas_collaboration_event_run", nameof(CanvasId), OrderByType.Asc, nameof(RunId), OrderByType.Asc, nameof(Sequence), OrderByType.Asc)]
[SugarIndex("ix_canvas_collaboration_event_note", nameof(CanvasId), OrderByType.Asc, nameof(NoteId), OrderByType.Asc)]
public sealed class AiWorkCanvasCollaborationEvent
{
    [SugarColumn(IsPrimaryKey = true, Length = 64)] public string CanvasId { get; set; } = "";
    [SugarColumn(IsPrimaryKey = true)] public long Sequence { get; set; }
    [SugarColumn(Length = 64)] public string RunId { get; set; } = "";
    [SugarColumn(Length = 32)] public string Kind { get; set; } = "";
    [SugarColumn(Length = 32)] public string Status { get; set; } = "";
    [SugarColumn(IsNullable = true, Length = 64)] public string? NodeId { get; set; }
    [SugarColumn(IsNullable = true, Length = 160, ColumnDataType = "nvarchar")] public string? NodeTitle { get; set; }
    [SugarColumn(IsNullable = true)] public int? Attempt { get; set; }
    [SugarColumn(IsNullable = true, Length = 32)] public string? AnnouncementCommandId { get; set; }
    [SugarColumn(IsNullable = true)] public int? AnnouncementVersion { get; set; }
    [SugarColumn(IsNullable = true, Length = 2000, ColumnDataType = "nvarchar")] public string? AnnouncementText { get; set; }
    [SugarColumn(IsNullable = true, Length = 128, ColumnDataType = "nvarchar")] public string? AnnouncementAuthor { get; set; }
    [SugarColumn(IsNullable = true, Length = 32)] public string? AnnouncementAgent { get; set; }
    [SugarColumn(IsNullable = true, Length = 32)] public string? FollowupId { get; set; }
    [SugarColumn(IsNullable = true, Length = 64)] public string? SubtaskProposalId { get; set; }
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string? DependencyChangeJson { get; set; }
    [SugarColumn(IsNullable = true, Length = 32)] public string? GoalCommandId { get; set; }
    [SugarColumn(IsNullable = true)] public int? GoalVersion { get; set; }
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string? GoalRevisionJson { get; set; }
    [SugarColumn(IsNullable = true)] public int? MaterialsVersion { get; set; }
    [SugarColumn(IsNullable = true, Length = 128, ColumnDataType = "nvarchar")] public string? MaterialsAuthor { get; set; }
    [SugarColumn(IsNullable = true)] public int? HandoffCount { get; set; }
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string? AcceptanceReceiptJson { get; set; }
    [SugarColumn(IsNullable = true, Length = 64)] public string? NoteId { get; set; }
    [SugarColumn(IsNullable = true)] public long? NoteProjectId { get; set; }
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string? NoteJson { get; set; }
    public int RunVersion { get; set; }
    public DateTime OccurredAt { get; set; }
}
