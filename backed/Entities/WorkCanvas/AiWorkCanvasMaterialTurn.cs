using SqlSugar;

namespace AiAgent.Backend.Entities.WorkCanvas;

[SugarTable("ai_work_canvas_material_turn")]
public sealed class AiWorkCanvasMaterialTurn
{
    [SugarColumn(IsPrimaryKey = true, Length = 128)] public string CommandId { get; set; } = "";
    [SugarColumn(Length = 64)] public string RunId { get; set; } = "";
    [SugarColumn(Length = 64)] public string UserId { get; set; } = "";
    [SugarColumn(Length = 64)] public string SessionId { get; set; } = "";
    [SugarColumn(Length = 64)] public string Fingerprint { get; set; } = "";
}
