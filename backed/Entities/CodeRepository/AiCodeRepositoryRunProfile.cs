using SqlSugar;

namespace AiAgent.Backend.Entities.CodeRepository;

/// <summary>
/// A verified development run configuration for one repository in a code project.
/// </summary>
[SugarTable("ai_code_repo_run")]
public sealed class AiCodeRepositoryRunProfile
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public long Id { get; set; }

    public long ProjectId { get; set; }

    public long RepositoryId { get; set; }

    [SugarColumn(Length = 16)]
    public string Role { get; set; } = "backend";

    [SugarColumn(Length = 512, IsNullable = true, ColumnDataType = "nvarchar")]
    public string? EntryPath { get; set; }

    [SugarColumn(Length = 128, IsNullable = true, ColumnDataType = "nvarchar")]
    public string? RunScript { get; set; }

    /// <summary>
    /// Optional verified test script name retained with the run profile so the
    /// chat runtime can explain the matching test command in context.
    /// </summary>
    [SugarColumn(Length = 128, IsNullable = true, ColumnDataType = "nvarchar")]
    public string? TestScript { get; set; }

    /// <summary>
    /// Preferred local development port. The runtime falls back to its managed
    /// range when this port is in use.
    /// </summary>
    [SugarColumn(IsNullable = true)]
    public int? PreferredPort { get; set; }

    [SugarColumn(Length = 256, IsNullable = true, ColumnDataType = "nvarchar")]
    public string? HealthPath { get; set; }

    public bool IsEnabled { get; set; } = true;

    public bool IsPreviewEnabled { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    [SugarColumn(IsNullable = true)]
    public DateTime? UpdatedAt { get; set; }
}
