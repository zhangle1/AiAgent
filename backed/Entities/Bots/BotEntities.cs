using SqlSugar;

namespace AiAgent.Backend.Entities.Bots;

// A personal Bot is its own primary room. Groups reference primary rooms by id.
[SugarTable("ai_bot_room")]
public sealed class AiBotRoom
{
    [SugarColumn(IsPrimaryKey = true, Length = 64)] public string Id { get; set; } = "";
    [SugarColumn(IsNullable = true, Length = 64)] public string UserId { get; set; } = "";
    [SugarColumn(IsNullable = true)] public long ProjectId { get; set; }
    [SugarColumn(IsNullable = true, Length = 64)] public string Fingerprint { get; set; } = "";
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar", Length = 64)] public string Name { get; set; } = "";
    [SugarColumn(IsNullable = true, Length = 32)] public string Template { get; set; } = "";
    [SugarColumn(IsNullable = true, Length = 256)] public string Model { get; set; } = "";
    [SugarColumn(IsNullable = true, Length = 16)] public string? Effort { get; set; }
    [SugarColumn(IsNullable = true, Length = 600)] public string Members { get; set; } = "";
    [SugarColumn(IsNullable = true)] public bool? Paused { get; set; }
    [SugarColumn(IsNullable = true, Length = 64)] public string? Computer { get; set; }
    [SugarColumn(IsNullable = true)] public bool? AutoMemory { get; set; }
    [SugarColumn(IsNullable = true)] public int? PatrolHours { get; set; }
    [SugarColumn(IsNullable = true)] public int? InactiveDays { get; set; }
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string? Participants { get; set; }
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string? Inbox { get; set; }
    [SugarColumn(IsNullable = true, Length = 1024)] public string? GroupPolicy { get; set; }
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar", Length = 160)] public string Preview { get; set; } = "";
    [SugarColumn(IsNullable = true)] public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
}

[SugarTable("ai_bot_entry")]
public sealed class AiBotEntry
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)] public long Id { get; set; }
    [SugarColumn(IsNullable = true, Length = 64)] public string RoomId { get; set; } = "";
    [SugarColumn(IsNullable = true, Length = 64)] public string RequestKey { get; set; } = "";
    [SugarColumn(IsNullable = true, Length = 64)] public string? BotId { get; set; }
    [SugarColumn(IsNullable = true, Length = 64)] public string? SenderId { get; set; }
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string? Attachments { get; set; }
    [SugarColumn(IsNullable = true)] public long ParentId { get; set; }
    [SugarColumn(IsNullable = true)] public long RetryOf { get; set; }
    [SugarColumn(IsNullable = true, Length = 24)] public string State { get; set; } = "sent";
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string Body { get; set; } = "";
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string? Progress { get; set; }
    [SugarColumn(IsNullable = true)] public long RevisionId { get; set; }
    [SugarColumn(IsNullable = true, Length = 320)] public string? HistoryIds { get; set; }
    [SugarColumn(IsNullable = true, Length = 256)] public string? Model { get; set; }
    [SugarColumn(IsNullable = true, Length = 16)] public string? Effort { get; set; }
    [SugarColumn(IsNullable = true)] public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

[SugarTable("ai_bot_revision")]
public sealed class AiBotRevision
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)] public long Id { get; set; }
    [SugarColumn(IsNullable = true, Length = 64)] public string BotId { get; set; } = "";
    [SugarColumn(IsNullable = true, Length = 32)] public string FileName { get; set; } = "";
    [SugarColumn(IsNullable = true, ColumnDataType = "nvarchar(max)")] public string Body { get; set; } = "";
    [SugarColumn(IsNullable = true)] public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

[SugarTable("ai_bot_patrol")]
public sealed class AiBotPatrol
{
    [SugarColumn(IsPrimaryKey = true, Length = 64)] public string BotId { get; set; } = "";
    [SugarColumn(IsNullable = true, Length = 64)] public string EvidenceKey { get; set; } = "";
    [SugarColumn(IsNullable = true)] public bool Dismissed { get; set; }
    [SugarColumn(IsNullable = true)] public DateTime CheckedAt { get; set; } = DateTime.UtcNow;
}
