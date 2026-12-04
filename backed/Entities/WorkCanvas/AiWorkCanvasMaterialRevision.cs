using SqlSugar;

namespace AiAgent.Backend.Entities.WorkCanvas;

[SugarTable("ai_work_canvas_material_revision")]
[SugarIndex("ux_canvas_material_revision_command", nameof(RunId), OrderByType.Asc, nameof(CommandId), OrderByType.Asc, true)]
public sealed class AiWorkCanvasMaterialRevision
{
    [SugarColumn(IsPrimaryKey = true, Length = 64)] public string RunId { get; set; } = "";
    [SugarColumn(IsPrimaryKey = true)] public int Version { get; set; }
    [SugarColumn(Length = 32)] public string CommandId { get; set; } = "";
    [SugarColumn(Length = 64)] public string Fingerprint { get; set; } = "";
    [SugarColumn(ColumnDataType = "nvarchar(max)")] public string MaterialsJson { get; set; } = "[]";
}
