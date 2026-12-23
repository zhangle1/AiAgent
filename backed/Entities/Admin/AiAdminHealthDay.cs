using SqlSugar;

namespace AiAgent.Backend.Entities.Admin;

[SugarTable("ai_admin_health_day")]
[SugarIndex("ix_admin_health_day_date", nameof(BusinessDate), OrderByType.Asc)]
public sealed class AiAdminHealthDay
{
    [SugarColumn(IsPrimaryKey = true, Length = 32)] public string Id { get; set; } = "";
    [SugarColumn(ColumnDataType = "date")] public DateTime BusinessDate { get; set; }
    [SugarColumn(ColumnDataType = "datetime2")] public DateTime ObservedAtUtc { get; set; }
    [SugarColumn(ColumnDataType = "nvarchar(max)")] public string MetricsJson { get; set; } = "";
}
